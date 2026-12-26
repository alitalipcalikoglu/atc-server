// The app store: templates from two sources (built in, and the admin's own: written or imported)
// installed as compose stacks. The answers live in the stack's `.env` (0600) and, encrypted with
// APP_KEY, in `store_install`, so an update can write the file again with the template's new version.
import { say } from '#lib/server/notify/text.js';
import { createHash, randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { appName } from '#lib/brand.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting } from '#lib/server/settings.js';
import { stack, storeInstall, storeKept, storeTemplate } from '#lib/server/db/schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { listContainers, listVolumes } from '#lib/server/docker/docker.js';
import { agent } from '#lib/server/agent/client.js';
import { notify } from '#lib/server/notify/events.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { checkTemplateSources } from '#lib/server/store/sources.js';
import {
	notPinned,
	pinImages,
	serviceImages,
	unpinned,
	type PinnedLine
} from '#lib/server/store/compose-import.js';
import { learnReview, reviewOf as reviewOfFile } from '#lib/server/store/compose-review.js';
import * as m from '#lib/paraglide/messages.js';
import {
	digestOf,
	runningDigests,
	stackPins,
	type ImagePins
} from '#lib/server/docker/image-pins.js';
import {
	cancelJob,
	follow,
	needHeavyPlace,
	noStopFromHere,
	runningJob,
	startJob,
	type Job
} from '#lib/server/platform/jobs.js';
import { JOB_STOPPED } from '#lib/jobs.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/server/platform/error-text.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { runBackup } from '#lib/server/backup/backups.js';
import {
	applyCaddy,
	caddyAfterUndo,
	caddyLater,
	createSite,
	deleteSite,
	domainConflicts,
	panelSite,
	listSites,
	getSite,
	parseDomains,
	type SiteRow
} from '#lib/server/sites/sites.js';
import { resolveContainerSites } from '#lib/server/sites/container-sites.js';
import {
	createStack,
	deleteStack,
	dropStack,
	getStack,
	keepPrevious,
	prepareStack,
	MAX_COMPOSE_BYTES,
	readCompose,
	STACK_ENV,
	stackImages,
	stackJob,
	updateStack,
	type StackRow,
	STACK_JOB
} from '#lib/server/docker/stacks.js';
import {
	answerProblems,
	fillIn,
	localText,
	newerVersion,
	templateSchema,
	type StoreInstallView,
	type StoreItem,
	type StoreCategory,
	type StorePage,
	STORE_CATEGORIES,
	STORE_PAGE_SIZE,
	type StoreSource,
	type StoreTemplate
} from '#lib/store.js';

export const STORE_JOB = 'store';
/** An install, update or stack job of `stack` that is still at work; none: undefined. */
export const storeWorkRunning = (stack: string): Job | undefined =>
	runningJob(`${STORE_JOB}.install:${stack}`) ??
	runningJob(`${STORE_JOB}.update:${stack}`) ??
	runningJob(`${STACK_JOB}:${stack}`);

// ---- templates ---------------------------------------------------------------------------------

const builtinJson = import.meta.glob<Record<string, unknown>>('./builtin/*/app.json', {
	eager: true,
	import: 'default'
});
const builtinCompose = import.meta.glob<string>('./builtin/*/compose.yaml', {
	eager: true,
	query: '?raw',
	import: 'default'
});

let builtin: StoreTemplate[] | null = null;
/** The templates that ship with the panel; a broken one fails the unit test, not the page. */
export function builtinTemplates(): StoreTemplate[] {
	builtin ??= Object.entries(builtinJson).flatMap(([path, json]) => {
		const compose = builtinCompose[path.replace(/app\.json$/, 'compose.yaml')];
		const r = templateSchema.safeParse({ ...json, compose });
		return r.success ? [r.data] : [];
	});
	return builtin;
}
export const builtinCount = (): number => Object.keys(builtinJson).length;

/** The built-in templates go by the app name set in the general settings. */
const brandName = (db: Db): string => appName(getSetting('app_name', db));

export type SourcedTemplate = { source: StoreSource; sourceName: string; template: StoreTemplate };

type Parsed = { key: string; list: SourcedTemplate[]; byRef: Map<string, SourcedTemplate> };
/** Parsed and checked templates per database, until an own template changes. */
const parsedCache = new WeakMap<Db, Parsed>();

/** What the cached list was built from: the own templates' count and last change. */
function sourcesKey(db: Db): string {
	const own = db
		.select({ n: sql<number>`count(*)`, at: sql<string | null>`max(${storeTemplate.updatedAt})` })
		.from(storeTemplate)
		.get();
	return JSON.stringify([own?.n ?? 0, own?.at ?? null]);
}

function parsed(db: Db): Parsed {
	const key = sourcesKey(db);
	const hit = parsedCache.get(db);
	if (hit?.key === key) return hit;
	const list: SourcedTemplate[] = builtinTemplates().map((template) => ({
		source: 'builtin',
		sourceName: '',
		template
	}));
	for (const r of db.select().from(storeTemplate).all()) {
		const t = templateSchema.safeParse(JSON.parse(r.template));
		if (t.success) list.push({ source: 'custom', sourceName: '', template: t.data });
	}
	const byRef = new Map(list.map((t) => [templateRef(t.source, t.template.id), t]));
	const fresh = { key, list, byRef };
	parsedCache.set(db, fresh);
	return fresh;
}

/** Every template of every source, built-in first. */
export function allTemplates(db: Db = getDb(), builtinName = brandName(db)): SourcedTemplate[] {
	return parsed(db).list.map((t) =>
		t.source === 'builtin' ? { ...t, sourceName: builtinName } : t
	);
}

export const templateRef = (source: StoreSource, id: string): string => `${source}/${id}`;

/** One template by its reference, without listing the others. */
export function findTemplate(ref: string, db: Db = getDb()): SourcedTemplate | undefined {
	return parsed(db).byRef.get(ref);
}

/** The built-in templates are reviewed with the panel; an own or imported one is shown its review. */
export const reviewOf = (source: StoreSource, t: Pick<StoreTemplate, 'compose'>) =>
	source === 'custom' ? reviewOfFile(t.compose) : [];

/** How long a page waits for the agent's reviews; the rest are made by the next page that asks. */
const REVIEW_WAIT_MS = 2500;
/**
 * Has the agent review the own templates among `list` that it has not reviewed yet, with made-up
 * answers in place of the ones an install would ask for. A failure leaves the reading of the text.
 */
export async function learnReviews(
	list: Pick<SourcedTemplate, 'source' | 'template'>[]
): Promise<void> {
	const all = (async () => {
		for (const { source, template: t } of list) {
			if (source !== 'custom') continue;
			const env = envFile({
				...resolveAnswers(t, {}).values,
				...panelValues('review', t.web ? 'review.example' : null)
			});
			await learnReview(t.compose, env).catch(() => undefined);
		}
	})();
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([all, new Promise((done) => (timer = setTimeout(done, REVIEW_WAIT_MS)))]);
	clearTimeout(timer);
}

function itemOf(
	{ source, sourceName, template: t }: SourcedTemplate,
	locale: string,
	installed: number
): StoreItem {
	return {
		ref: templateRef(source, t.id),
		source,
		sourceName,
		id: t.id,
		name: t.name,
		description: localText(t.description, locale),
		category: t.category,
		version: t.version,
		color: t.color,
		website: t.website ?? null,
		fields: t.fields,
		hasWeb: Boolean(t.web),
		domainRequired: t.web?.domain === 'required',
		httpsRequired: t.web?.https === 'required',
		installed,
		review: reviewOf(source, t)
	};
}

function installCounts(db: Db): Map<string, number> {
	const counts = new Map<string, number>();
	for (const i of db.select().from(storeInstall).all()) {
		const ref = templateRef(i.source as StoreSource, i.templateId);
		counts.set(ref, (counts.get(ref) ?? 0) + 1);
	}
	return counts;
}

export type StoreQuery = { q: string; category: StoreCategory | null; page: number };

/** One page of the store, searched and filtered on the server: only that page is sent. */
export function searchStore(
	locale: string,
	{ q, category, page }: StoreQuery,
	db: Db = getDb(),
	builtinName = brandName(db)
): StorePage {
	const list = parsed(db).list;
	const categories = STORE_CATEGORIES.filter((c) => list.some((t) => t.template.category === c));
	const needle = q.trim().toLocaleLowerCase(locale);
	const hits = list.filter(
		({ template: t }) =>
			(category === null || t.category === category) &&
			(needle === '' ||
				`${t.id} ${t.name} ${localText(t.description, locale)}`
					.toLocaleLowerCase(locale)
					.includes(needle))
	);
	const pages = Math.max(1, Math.ceil(hits.length / STORE_PAGE_SIZE));
	const at = Math.min(Math.max(1, page), pages);
	const counts = installCounts(db);
	const items = hits
		.slice((at - 1) * STORE_PAGE_SIZE, at * STORE_PAGE_SIZE)
		.map((t) =>
			itemOf(
				t.source === 'builtin' ? { ...t, sourceName: builtinName } : t,
				locale,
				counts.get(templateRef(t.source, t.template.id)) ?? 0
			)
		);
	return { items, total: hits.length, all: list.length, page: at, pages, categories };
}

/** One template as the store shows it; undefined when its source has it no more. */
export function storeItem(ref: string, locale: string, db: Db = getDb()): StoreItem | undefined {
	const t = findTemplate(ref, db);
	return t && itemOf(t, locale, installCounts(db).get(ref) ?? 0);
}

// ---- installs ----------------------------------------------------------------------------------

export type InstallRow = typeof storeInstall.$inferSelect;
export class StoreError extends Error {
	constructor(
		readonly code:
			| 'not_found'
			| 'exists'
			| 'answers'
			| 'domain'
			| 'domain_taken'
			| 'https_required'
			| 'running'
			| 'old_data',
		message: string,
		readonly fields: Record<string, string> = {}
	) {
		super(message);
	}
}

export function listInstalls(db: Db = getDb()): InstallRow[] {
	return db.select().from(storeInstall).orderBy(storeInstall.stack).all();
}
export function getInstall(stackName: string, db: Db = getDb()): InstallRow | undefined {
	return db.select().from(storeInstall).where(eq(storeInstall.stack, stackName)).get();
}

/** A strong URL-safe secret, made in memory. */
export const generateSecret = (): string => randomBytes(24).toString('base64url');

/** `.env` lines; values are single-quoted, so compose reads them literally (`$` included). */
export function envFile(values: Record<string, string>): string {
	return (
		Object.entries(values)
			.map(([k, v]) => `${k}='${v}'`)
			.join('\n') + '\n'
	);
}

/** The panel's own keys for a stack with this site domain (or none). */
export const panelValues = (
	stackName: string,
	domain: string | null,
	https = true
): Record<string, string> => ({
	ATC_STACK: stackName,
	ATC_DOMAIN: domain ?? '',
	ATC_URL: domain ? `${https ? 'https' : 'http'}://${domain}` : '',
	ATC_HTTPS: String(Boolean(domain) && https)
});

/**
 * The template's answers: what was given, the defaults of what was not, and a fresh secret for each
 * empty generated password. `previous` (an update) keeps the answers of the installed version.
 */
export function resolveAnswers(
	t: Pick<StoreTemplate, 'fields'>,
	given: Record<string, string>,
	previous: Record<string, string> = {}
): { values: Record<string, string>; generated: string[] } {
	const values: Record<string, string> = {};
	const generated: string[] = [];
	for (const f of t.fields) {
		// a field left empty is not an answer: what was answered before stands
		const v = (given[f.key] ?? '').trim() || (previous[f.key] ?? '').trim();
		if (v !== '') values[f.key] = v;
		else if (f.type === 'password' && f.generate) {
			values[f.key] = generateSecret();
			generated.push(f.key);
		} else values[f.key] = f.default ?? '';
	}
	return { values, generated };
}

const readValues = (row: InstallRow): Record<string, string> =>
	JSON.parse(decryptSecret(row.valuesEnc)) as Record<string, string>;

export type InstallInput = {
	ref: string;
	stack: string;
	domain: string | null;
	/** The site gets a certificate (HTTPS) or stays plain HTTP. */
	https: boolean;
	answers: Record<string, string>;
};
export type InstallResult = {
	job: Job;
	stack: string;
	notes: string;
	/** Generated passwords, shown once. */
	secrets: { key: string; label: string; value: string }[];
	/** The site's address with its scheme, when a domain was given. */
	site: string | null;
	/** Installed with the answers of an app removed earlier under this name, whose data is still here. */
	kept: boolean;
};

/** SHA-256 of a compose file as the panel wrote it. */
export const fileHash = (compose: string): string =>
	createHash('sha256').update(compose).digest('hex');

/**
 * What an app removed earlier under this name left behind: its volumes, and its answers when it was
 * an app of the same template. Answers whose volumes are gone are forgotten here.
 */
async function leftBehind(
	stackName: string,
	found: SourcedTemplate,
	db: Db
): Promise<{ volumes: string[]; values: Record<string, string> | null }> {
	const volumes = (await listVolumes())
		.filter((v) => v.labels['com.docker.compose.project'] === stackName)
		.map((v) => v.name);
	const kept = db.select().from(storeKept).where(eq(storeKept.stack, stackName)).get();
	if (volumes.length === 0) {
		if (kept) db.delete(storeKept).where(eq(storeKept.stack, stackName)).run();
		return { volumes, values: null };
	}
	const same = kept?.source === found.source && kept.templateId === found.template.id;
	return {
		volumes,
		values: same ? (JSON.parse(decryptSecret(kept.valuesEnc)) as Record<string, string>) : null
	};
}

const webRef = (stackName: string, t: Pick<StoreTemplate, 'web'>): string =>
	`${stackName}/${t.web?.service ?? ''}`;
/** Makes the site of an app: its domain leads to the web service of the stack. */
const siteFor = (
	t: StoreTemplate,
	stackName: string,
	domain: string,
	https: boolean,
	db: Db
): SiteRow =>
	createSite(
		{
			name: `${t.name} (${stackName})`,
			domains: [domain],
			kind: 'container',
			container: webRef(stackName, t),
			containerPort: t.web?.port,
			tls: https ? 'auto' : 'none',
			spa: false
		},
		db
	);

export async function installTemplate(
	input: InstallInput,
	locale: string,
	db: Db = getDb()
): Promise<InstallResult> {
	const found = findTemplate(input.ref, db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const problems = answerProblems(t, input.answers);
	if (Object.keys(problems).length) throw new StoreError('answers', 'answers', problems);
	if (db.select().from(stack).where(eq(stack.name, input.stack)).get())
		throw new StoreError('exists', `stack ${input.stack} exists`);
	const kind = `${STORE_JOB}.install:${input.stack}`;
	// before anything is made: with the line of heavy work full the job could not start, and the
	// stack, the site and the record stayed behind with passwords nobody was shown (audit 2026-12-23)
	needHeavyPlace(kind);
	// Database images set their password on an empty volume only: an app that finds the data of an
	// earlier one under its name needs the passwords that data was made with.
	const old = await leftBehind(input.stack, found, db);
	if (old.volumes.length && !old.values) {
		const unknown = t.fields.some(
			(f) => f.type === 'password' && f.generate && !(input.answers[f.key] ?? '').trim()
		);
		if (unknown) throw new StoreError('old_data', old.volumes.join(', '));
	}
	const { values, generated } = resolveAnswers(t, input.answers, old.values ?? {});
	const domain = t.web ? input.domain : null;
	// a domain another site or the panel uses is said before anything is made
	if (domain && domainConflicts([domain], listSites(db), undefined, panelSite(), db).length)
		throw new StoreError('domain_taken', domain);
	const env = envFile({ ...values, ...panelValues(input.stack, domain, input.https) });
	// the stack first: its validation rejects a template the agent does not allow before a site exists
	const row = await createStack(input.stack, t.compose, env);
	let site: SiteRow | null = null;
	let job: Job;
	try {
		if (domain && t.web) {
			try {
				site = siteFor(t, input.stack, domain, input.https, db);
				await applyCaddy();
			} catch (e) {
				throw new StoreError('domain', errMessage(e));
			}
		}
		const now = new Date().toISOString();
		db.insert(storeInstall)
			.values({
				stack: input.stack,
				source: found.source,
				templateId: t.id,
				name: t.name,
				color: t.color,
				version: t.version,
				valuesEnc: encryptSecret(JSON.stringify(values)),
				siteId: site?.id ?? null,
				fileHash: fileHash(t.compose),
				siteUrl: panelValues(input.stack, domain, input.https).ATC_URL,
				createdAt: now,
				updatedAt: now
			})
			.run();
		job = startJob(
			kind,
			async (emit, signal) => {
				await follow(stackJob(row, 'up', false, agent, signal), emit);
				if (site) await resolveContainerSites().then(() => applyCaddy());
				await recordPins(input.stack, db);
				return { ok: true };
			},
			{ exclusive: true, cancellable: true }
		);
	} catch (e) {
		// nothing runs yet: everything made so far is taken back, so the same name can be tried again
		db.delete(storeInstall).where(eq(storeInstall.stack, input.stack)).run();
		if (site) {
			deleteSite(site.id, db);
			await applyCaddy().catch((err: unknown) => caddyLater(err));
		}
		await dropStack(row);
		throw e;
	}
	// the answers live in the record of the install from here on
	db.delete(storeKept).where(eq(storeKept.stack, input.stack)).run();
	const shown = Object.fromEntries(
		Object.entries(values).filter(([k]) => t.fields.find((f) => f.key === k)?.type !== 'password')
	);
	return {
		job,
		stack: input.stack,
		notes: fillIn(localText(t.notes, locale), {
			...shown,
			...panelValues(input.stack, domain, input.https)
		}),
		secrets: generated.map((key) => ({
			key,
			label: localText(t.fields.find((f) => f.key === key)!.label, locale),
			value: values[key]
		})),
		site: domain ? panelValues(input.stack, domain, input.https).ATC_URL : null,
		kept: old.values !== null
	};
}

/** Writes down the digests the stack's images run with; nothing is lost when they cannot be read. */
async function recordPins(name: string, db: Db): Promise<void> {
	const pins = await stackPins(name).catch((err: unknown) => {
		log.warn({ stack: name, err: errMessage(err) }, 'store: the image digests could not be read');
		return {};
	});
	if (Object.keys(pins).length)
		db.update(storeInstall)
			.set({ images: JSON.stringify(pins) })
			.where(eq(storeInstall.stack, name))
			.run();
}

const siteDomain = (row: InstallRow, db: Db): string | null => {
	const s = row.siteId ? getSite(row.siteId, db) : undefined;
	return s ? (parseDomains(s)[0] ?? null) : null;
};
/** Whether the install's site serves HTTPS now (it may have been switched since). */
const siteHttps = (row: InstallRow, db: Db): boolean => {
	const s = row.siteId ? getSite(row.siteId, db) : undefined;
	return s ? s.tls !== 'none' : true;
};

/** The address of the install's site as the app is to know it; empty without one. */
const siteAddress = (row: InstallRow, db: Db): string =>
	panelValues(row.stack, siteDomain(row, db), siteHttps(row, db)).ATC_URL;
/** Sites somebody made for the web service of this install and the panel did not tie to it. */
const looseSites = (row: InstallRow, t: Pick<StoreTemplate, 'web'>, db: Db): SiteRow[] =>
	t.web
		? listSites(db).filter((s) => s.kind === 'container' && s.container === webRef(row.stack, t))
		: [];

export async function installViews(db: Db = getDb()): Promise<StoreInstallView[]> {
	const rows = listInstalls(db);
	if (rows.length === 0) return [];
	const templates = allTemplates(db);
	const containers = await listContainers(true).catch(() => []);
	// only where a new version would replace the file: is it still the one the panel wrote?
	const edits = new Map<string, { before: string; after: string }>();
	await Promise.all(
		rows.map(async (r) => {
			const t = templates.find(
				(x) =>
					templateRef(x.source, x.template.id) ===
					templateRef(r.source as StoreSource, r.templateId)
			)?.template;
			if (!t || r.fileHash === null || !newerVersion(t.version, r.version)) return;
			const now = await readCompose(getStack(r.stack)).catch(() => null);
			if (now !== null && editedByHand(r, now))
				edits.set(r.stack, { before: now, after: t.compose });
		})
	);
	return rows.map((r) => {
		const ref = templateRef(r.source as StoreSource, r.templateId);
		const t = templates.find((x) => templateRef(x.source, x.template.id) === ref)?.template;
		const own = containers.filter((c) => c.composeProject === r.stack);
		const up = own.filter((c) => c.state === 'running').length;
		const domain = siteDomain(r, db);
		return {
			stack: r.stack,
			ref,
			name: r.name,
			color: r.color,
			version: r.version,
			update: t && newerVersion(t.version, r.version) ? t.version : null,
			imageUpdate: r.imageUpdate,
			orphan: !t,
			state: storeWorkRunning(r.stack)
				? 'busy'
				: up === 0
					? 'stopped'
					: up < own.length
						? 'partial'
						: 'running',
			site: r.siteId && domain ? { id: r.siteId, domain, https: siteHttps(r, db) } : null,
			web: t?.web
				? {
						httpsRequired: t.web.https === 'required',
						// a site made by hand for this app is offered first
						offer: domain ? '' : (looseSites(r, t, db).flatMap(parseDomains)[0] ?? '')
					}
				: null,
			addressOld: domain !== null && r.siteUrl !== null && r.siteUrl !== siteAddress(r, db),
			pinned: r.pinned !== null,
			installedAt: r.createdAt,
			review: t ? reviewOf(r.source as StoreSource, t) : [],
			edited: edits.get(r.stack) ?? null
		};
	});
}

/** What an update does to the stack on the server; tests put their own in. */
export type UpdateSteps = {
	/** The backup of the stack and the panel's records before anything changes. */
	backup: () => Job;
	/** The compose file and `.env` as they are now. */
	current: () => Promise<{ compose: string; env: string }>;
	/** What the stack's containers run now, by digest. */
	pins: () => Promise<ImagePins>;
	/**
	 * Judges the new files and brings their images while the stack runs on with the old ones:
	 * nothing has changed when this is given up.
	 */
	prepare: (
		compose: string,
		env: string,
		emit: (line: string) => void,
		signal: AbortSignal
	) => Promise<void>;
	/** Leaves the files that are about to be replaced beside the new ones (`.previous`). */
	keep: (compose: string, env: string) => Promise<void>;
	/** Validates and writes the files. */
	write: (compose: string, env: string) => Promise<void>;
	/**
	 * `update` pulls and recreates; `up` brings the written file up. `within`: the signal of the
	 * update, which can be given up until the containers change.
	 */
	run: (verb: 'update' | 'up', within?: AbortSignal) => Job;
	/** The image of each service of the written file as compose resolves it; null: not known. */
	resolved: () => Promise<Record<string, string | null> | null>;
};

function defaultSteps(row: InstallRow, stackRow: StackRow, db: Db): UpdateSteps {
	const read = (path: string) =>
		agent
			.call('fs.read', { path, maxBytes: MAX_COMPOSE_BYTES }, { timeoutMs: 20_000 })
			.then((r) => r.content);
	return {
		backup: () =>
			runBackup('manual', { repoIds: listRepos(db).map((r) => r.id), stack: row.stack }),
		current: async () => ({
			compose: await readCompose(stackRow),
			// only a file that is not there is an empty one: one that could not be read stops the
			// update before anything changes, or the way back would write an empty file over the
			// passwords (audit 2026-12-23)
			env: await read(`${stackRow.dir}/${STACK_ENV}`).catch((err: unknown) => {
				if (err instanceof AgentError && err.code === 'not_found') return '';
				throw new Error(`${STACK_ENV} could not be read: ${errMessage(err)}`, { cause: err });
			})
		}),
		pins: () => stackPins(row.stack),
		prepare: (compose, env, emit, signal) => prepareStack(stackRow, compose, env, emit, signal),
		keep: (compose, env) => keepPrevious(stackRow, compose, env),
		write: (compose, env) => updateStack(stackRow, compose, env),
		run: (verb, within) => stackJob(stackRow, verb, false, agent, within),
		resolved: () => stackImages(stackRow)
	};
}

const errorText = (e: unknown) => errMessage(e);
const savedPins = (row: Pick<InstallRow, 'images'>): ImagePins =>
	row.images ? (JSON.parse(row.images) as ImagePins) : {};

/**
 * What an update that has begun needs to be undone: written to the database before anything
 * changes. In memory only, it was lost with a panel that ended half way; the stack stayed with
 * some services new and some old, and the next try took that half-new state for "the previous
 * one" (audit 2026-12-23).
 */
export type UpdateJournal = {
	version: string;
	compose: string;
	env: string;
	pins: ImagePins;
	at: string;
	/** The file was edited by hand: what comes back stays known as edited. None: before 1.68.11. */
	edited?: boolean;
};
const journalOf = (row: Pick<InstallRow, 'pendingUpdate'>): UpdateJournal | null =>
	row.pendingUpdate ? (JSON.parse(decryptSecret(row.pendingUpdate)) as UpdateJournal) : null;

/**
 * Puts the files of the journal back with their images pinned by digest and brings the stack up
 * (its services are watched like after any start). Returns what the record of the install says of
 * the file from here on: the lines from before the pins, and its hash. One that was edited by hand
 * keeps the earlier hash, or the next version would replace the edits without a word.
 */
async function putBack(
	s: UpdateSteps,
	j: Pick<UpdateJournal, 'compose' | 'env' | 'pins' | 'edited'>,
	row: Pick<InstallRow, 'fileHash'>,
	emit: (line: string) => void
): Promise<Pick<InstallRow, 'fileHash' | 'pinned'>> {
	const services = Object.keys(j.pins);
	if (services.length)
		emit(`-- images pinned: ${services.map((k) => `${k} ${j.pins[k]}`).join(', ')}`);
	const pinned = pinImages(j.compose, j.pins);
	// review: a service left on its tag would start the version that just failed
	if (pinned.missed.length > 0) throw new Error(`images not pinned: ${pinned.missed.join(', ')}`);
	await s.write(pinned.yaml, j.env);
	// compose's own reading of it: what the line reader missed is found here
	const wrong = notPinned((await s.resolved()) ?? {}, j.pins);
	if (wrong.length > 0) throw new Error(`images not pinned: ${wrong.join(', ')}`);
	await follow(s.run('up'), emit);
	return {
		fileHash: (j.edited ?? editedByHand(row, j.compose)) ? row.fileHash : fileHash(pinned.yaml),
		pinned: pinned.lines.length ? JSON.stringify(pinned.lines) : null
	};
}

/**
 * The compose file without the pins a failed update left in it. An update on the pinned file
 * brought nothing, cleared the mark of the newer images and called that a success; the app stayed on
 * its old images until the template's version rose (audit 2026-12-26). `t`: for an install whose
 * update failed before the panel kept the lines, whose file is the template's own with these pins.
 */
function withoutPins(
	row: InstallRow,
	compose: string,
	t: Pick<StoreTemplate, 'compose' | 'version'>,
	pins: ImagePins
): string {
	if (row.pinned) return unpinned(compose, JSON.parse(row.pinned) as PinnedLine[]);
	return t.version === row.version && pinImages(t.compose, pins).yaml === compose
		? t.compose
		: compose;
}

/** Whether the compose file of an install is no longer the one the panel wrote. */
export const editedByHand = (row: Pick<InstallRow, 'fileHash'>, compose: string): boolean =>
	row.fileHash !== null && fileHash(compose) !== row.fileHash;

/**
 * Backs up first when asked (the stack and the panel's records, to every repository). A new
 * version of the template is then judged and its images are brought while the app runs on; only
 * then are the files written (the replaced ones stay beside them as `.previous`) and the stack is
 * started and watched. Newer images of the same version leave the files alone. A backup that did
 * not end complete stops the update before anything changes, and until the containers change the
 * update can be stopped. When it fails, the previous compose file and `.env` come back with the
 * previous images pinned by digest and the stack is brought up again; the job fails and says
 * whether the way back worked. `overwrite`: the admin was shown that the file was edited by hand.
 */
export function updateInstall(
	row: InstallRow,
	backupFirst: boolean,
	db: Db = getDb(),
	steps?: UpdateSteps,
	opts: { overwrite?: boolean } = {}
): Job {
	const found = findTemplate(templateRef(row.source as StoreSource, row.templateId), db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	const set = (values: Partial<InstallRow>): void => {
		db.update(storeInstall).set(values).where(eq(storeInstall.stack, row.stack)).run();
	};
	return startJob(
		`${STORE_JOB}.update:${row.stack}`,
		async (emit, signal) => {
			const stopped = (): void => {
				if (signal.aborted) throw new Error(JOB_STOPPED);
			};
			if (backupFirst) {
				emit('== backup');
				// the stack and the panel's records: enough to come back to, without copying the server.
				// A partial backup fails its job too: an incomplete one is not one to come back to
				const backup = s.backup();
				const stop = (): void => void cancelJob(backup.id);
				signal.addEventListener('abort', stop, { once: true });
				await follow(backup, emit)
					.catch((e: unknown) => {
						throw new Error(`backup not complete, nothing was changed: ${errorText(e)}`, {
							cause: e
						});
					})
					.finally(() => signal.removeEventListener('abort', stop));
			}
			stopped();
			const { values } = resolveAnswers(t, {}, readValues(row));
			const env = envFile({
				...values,
				...panelValues(row.stack, siteDomain(row, db), siteHttps(row, db))
			});
			const current = await s.current();
			const pins = {
				...savedPins(row),
				...(await s.pins().catch((e: unknown) => {
					emit(`-- the running images could not be read: ${errorText(e)}`);
					return {};
				}))
			};
			const edited = editedByHand(row, current.compose);
			const bare = withoutPins(row, current.compose, t, pins);
			// The way back: the files as they are and the exact images running now. An update that
			// began earlier and never ended has written it down already, and what is on the disk and
			// running now is its half-done work, not "the previous version".
			const journal: UpdateJournal = journalOf(row) ?? {
				version: row.version,
				compose: bare,
				env: current.env,
				pins,
				at: new Date().toISOString(),
				edited
			};
			// newer images of the installed version: the files stay as they are, edits included
			const rewrite = newerVersion(t.version, row.version) || row.pendingUpdate !== null;
			if (rewrite && edited && !opts.overwrite) throw new Error(m.store_error_edited());
			emit(`== ${t.name} ${row.version} → ${t.version}`);
			if (rewrite) await s.prepare(t.compose, env, emit, signal);
			stopped();
			set({ pendingUpdate: encryptSecret(JSON.stringify(journal)) });
			try {
				if (rewrite) {
					// from here the files change
					noStopFromHere(signal);
					await s.keep(current.compose, current.env);
					await s.write(t.compose, env);
					await follow(s.run('up'), emit);
				} else {
					if (bare !== current.compose) {
						emit('-- the images a failed update had pinned follow their tags again');
						await s.write(bare, current.env);
					}
					await follow(s.run('update', signal), emit);
				}
			} catch (e) {
				// given up while the images came: nothing was changed but the pins taken out
				if (signal.aborted) {
					if (!rewrite && bare !== current.compose) await s.write(current.compose, current.env);
					set({ pendingUpdate: null });
					throw e;
				}
				emit(`!! update failed: ${errorText(e)}`);
				emit(`== rollback to ${journal.version}`);
				let back: Awaited<ReturnType<typeof putBack>>;
				try {
					back = await putBack(s, journal, row, emit);
				} catch (err) {
					throw new Error(
						`update failed (${errorText(e)}) and the rollback failed too: ${errorText(err)}`,
						{ cause: err }
					);
				}
				set({ pendingUpdate: null, ...back });
				throw new Error(
					`update failed and was rolled back to ${journal.version} with its previous images: ${errorText(e)}`,
					{ cause: e }
				);
			}
			const now = await s.pins().catch(() => ({}));
			set({
				version: t.version,
				color: t.color,
				valuesEnc: encryptSecret(JSON.stringify(values)),
				// the images were just pulled
				imageUpdate: false,
				images: Object.keys(now).length ? JSON.stringify(now) : null,
				...(rewrite
					? { fileHash: fileHash(t.compose), siteUrl: siteAddress(row, db) }
					: bare !== current.compose && !edited
						? { fileHash: fileHash(bare) }
						: {}),
				pinned: null,
				pendingUpdate: null,
				updatedAt: new Date().toISOString()
			});
			return { ok: true };
		},
		{ exclusive: true, cancellable: true }
	);
}

/** The `.env` with the panel's own keys written anew; every other line stays as it is. */
export function withPanelValues(env: string, values: Record<string, string>): string {
	const others = env
		.split('\n')
		.filter((l) => !Object.keys(values).some((k) => l.startsWith(`${k}=`)))
		.join('\n')
		.trimEnd();
	return `${others}${others ? '\n' : ''}${envFile(values)}`;
}

/**
 * Tells an installed app the address it is reached at: the site is made, or tied to it when
 * somebody made it by hand, the address goes into the `.env`, and the app is started with it. An
 * app whose domain came after its installation never learnt it: its links and webhooks had none,
 * and it was removed without its site (audit 2026-12-26). With a site already, its own domain and
 * HTTPS are written.
 */
export async function setInstallAddress(
	row: InstallRow,
	given: { domain: string; https: boolean },
	db: Db = getDb(),
	steps?: UpdateSteps
): Promise<{ job: Job; domain: string; made: boolean }> {
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	if (!t) throw new StoreError('not_found', 'template not found');
	if (!t.web) throw new StoreError('domain', 'no web service');
	const kind = `${STORE_JOB}.update:${row.stack}`;
	needHeavyPlace(kind);
	if (storeWorkRunning(row.stack)) throw new StoreError('running', row.stack);
	let made: SiteRow | null = null;
	if (siteDomain(row, db) === null) {
		const loose = looseSites(row, t, db).find((s) => parseDomains(s).includes(given.domain));
		if (!loose && domainConflicts([given.domain], listSites(db), undefined, panelSite(), db).length)
			throw new StoreError('domain_taken', given.domain);
		// a site opened by hand counts as it is, not as the form asked
		if (t.web.https === 'required' && !(loose ? loose.tls !== 'none' : given.https))
			throw new StoreError('https_required', given.domain);
		try {
			made = loose ? null : siteFor(t, row.stack, given.domain, given.https, db);
			if (made) await applyCaddy();
		} catch (e) {
			if (made) {
				deleteSite(made.id, db);
				caddyAfterUndo(e);
			}
			throw new StoreError('domain', errMessage(e));
		}
		row = { ...row, siteId: made?.id ?? loose?.id ?? null };
		db.update(storeInstall)
			.set({ siteId: row.siteId })
			.where(eq(storeInstall.stack, row.stack))
			.run();
	}
	const values = panelValues(row.stack, siteDomain(row, db), siteHttps(row, db));
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	const job = startJob(
		kind,
		async (emit, signal) => {
			const { compose, env } = await s.current();
			noStopFromHere(signal);
			emit(`== ${values.ATC_URL}`);
			await s.write(compose, withPanelValues(env, values));
			try {
				await follow(s.run('up'), emit);
			} catch (e) {
				// the app runs on with the address it had
				emit(`!! ${errorText(e)}`);
				await s.write(compose, env);
				await follow(s.run('up'), emit);
				throw e;
			}
			db.update(storeInstall)
				.set({ siteUrl: values.ATC_URL, updatedAt: new Date().toISOString() })
				.where(eq(storeInstall.stack, row.stack))
				.run();
			await resolveContainerSites().then(() => applyCaddy());
			return { ok: true };
		},
		{ exclusive: true, cancellable: true }
	);
	return { job, domain: values.ATC_DOMAIN, made: made !== null };
}

/**
 * At the start of the panel: an update the last run did not see the end of is put back to the
 * version from before it, and the admin is told. One that cannot be put back keeps its record: the
 * next start, or the next update, begins from it.
 */
export function recoverStoreUpdates(
	db: Db = getDb(),
	stepsOf: (row: InstallRow) => UpdateSteps = (row) => defaultSteps(row, getStack(row.stack), db)
): Job[] {
	const jobs: Job[] = [];
	for (const row of listInstalls(db)) {
		const journal = journalOf(row);
		if (!journal) continue;
		const told = (ok: boolean, body: string): void => {
			notify(
				'store.update',
				{
					key: `${row.stack}:reverted`,
					severity: ok ? 'warning' : 'critical',
					title: say(ok ? 'update_reverted' : 'update_not_reverted', {
						name: row.name,
						stack: row.stack,
						version: journal.version
					}),
					body,
					data: { stack: row.stack, version: journal.version }
				},
				{ db }
			);
		};
		try {
			jobs.push(
				startJob(
					`${STORE_JOB}.update:${row.stack}`,
					async (emit) => {
						emit(`== the update begun at ${journal.at} did not end: back to ${journal.version}`);
						try {
							const back = await putBack(stepsOf(row), journal, row, emit);
							db.update(storeInstall)
								.set({ pendingUpdate: null, ...back })
								.where(eq(storeInstall.stack, row.stack))
								.run();
							told(true, '');
						} catch (e) {
							told(false, errorText(e));
							throw e;
						}
						return { ok: true };
					},
					{ exclusive: true }
				)
			);
		} catch (err) {
			log.warn({ err, stack: row.stack }, 'store update not put back');
		}
	}
	return jobs;
}

/**
 * `down` (with the volumes when asked), then the site made at install and the files. An app that
 * cannot be stopped keeps its site and its place in the store. With its data kept, its answers are
 * kept too, under the name of its stack: the passwords its volumes were made with.
 */
export function removeInstall(
	row: InstallRow,
	removeData: boolean,
	db: Db = getDb(),
	opts: { forget?: boolean } = {}
): Job {
	return deleteStack(getStack(row.stack), removeData, {
		...opts,
		removed: async () => {
			// the site and the store record go together: a stop between them would leave a record
			// whose site is gone, or a site whose app is gone
			db.transaction(() => {
				if (row.siteId && getSite(row.siteId, db)) deleteSite(row.siteId, db);
				db.delete(storeKept).where(eq(storeKept.stack, row.stack)).run();
				if (!removeData)
					db.insert(storeKept)
						.values({
							stack: row.stack,
							source: row.source,
							templateId: row.templateId,
							valuesEnc: row.valuesEnc,
							removedAt: new Date().toISOString()
						})
						.run();
				db.delete(storeInstall).where(eq(storeInstall.stack, row.stack)).run();
			});
			// all records are gone already: a load that fails is tried again, the removal is no failure
			if (row.siteId) await applyCaddy().catch((err: unknown) => caddyLater(err));
		}
	});
}

// ---- updates of the images -------------------------------------------------------------------------

/** The images a compose file names literally (`image: name:tag`); computed ones are left out. */
export function composeImages(compose: string): string[] {
	const out = new Set<string>();
	for (const m of compose.matchAll(/^\s*image:\s*['"]?([^\s'"#]+)['"]?\s*(?:#.*)?$/gm))
		if (!m[1].includes('$')) out.add(m[1]);
	return [...out];
}

/** Images asked about in one agent call; the agent asks the registries one image at a time. */
const IMAGES_PER_CALL = 25;

/**
 * The daily look at the store: reads the sources own templates were imported from (a changed compose
 * file waits for the admin), then asks the registries, with HEAD requests only, whether the tags of
 * the installs have newer images than the ones pulled. An image several installs share is asked
 * about once; a failing registry only leaves the installs that use it as they were.
 */
export async function checkStoreUpdates(
	db: Db = getDb(),
	now = new Date(),
	sources: (db: Db) => Promise<unknown> = checkTemplateSources,
	ask: (images: string[]) => Promise<OpResult<'docker.image.updates'>> = (images) =>
		agent.call('docker.image.updates', { images }, { timeoutMs: 120_000 }),
	running: typeof runningDigests = runningDigests
): Promise<{ checked: number; updates: number }> {
	await sources(db).catch(() => undefined);
	const installs = listInstalls(db).map((row) => {
		const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
		return {
			row,
			compose: t?.compose ?? '',
			images: t ? composeImages(t.compose).slice(0, 50) : []
		};
	});
	const unique = [...new Set(installs.flatMap((i) => i.images))];
	type ImageAnswer = OpResult<'docker.image.updates'>['images'][number];
	const answers = new Map<string, ImageAnswer>();
	for (let i = 0; i < unique.length; i += IMAGES_PER_CALL) {
		const r = await ask(unique.slice(i, i + IMAGES_PER_CALL)).catch(() => null);
		for (const a of r?.images ?? []) answers.set(a.image, a);
	}
	// What each app runs, not what the tag names here: of two apps on one tag the first one's update
	// brought the image, and the other was said to be current while it ran the old one, security
	// fixes left out (audit 2026-12-26). The tag's copy is asked where nothing better is known.
	const runs = await running(installs.map((i) => i.row.stack)).catch((err: unknown) => {
		log.warn({ err }, 'store: what the apps run could not be read');
		return new Map<string, Record<string, string[]>>();
	});
	const newer = (row: InstallRow, compose: string, a: ImageAnswer): boolean => {
		if (a.remote === null) return a.update;
		const saved = savedPins(row);
		const own = Object.entries(serviceImages(compose))
			.filter(([, image]) => image === a.image)
			.flatMap(([service]) => {
				const recorded = digestOf(saved[service] ?? '');
				const digests = runs.get(row.stack)?.[service] ?? (recorded ? [recorded] : null);
				return digests ? [digests] : [];
			});
		return own.length ? own.some((digests) => !digests.includes(a.remote!)) : a.update;
	};
	let checked = 0;
	let updates = 0;
	for (const { row, compose, images } of installs) {
		// a registry that did not answer says nothing about its image
		const known = images.flatMap((i) => {
			const a = answers.get(i);
			return a && a.error === null ? [{ image: i, update: newer(row, compose, a) }] : [];
		});
		if (known.length === 0) continue;
		const update = known.some((i) => i.update);
		checked++;
		if (update) updates++;
		// told once, when the install first has newer images
		if (update && !row.imageUpdate)
			notify(
				'store.update',
				{
					key: row.stack,
					severity: 'info',
					title: say('images_update', { name: row.name, stack: row.stack }),
					body: known
						.filter((i) => i.update)
						.map((i) => i.image)
						.join(', '),
					data: { stack: row.stack, images: known.filter((i) => i.update).map((i) => i.image) }
				},
				{ db }
			);
		db.update(storeInstall)
			.set({ imageUpdate: update, imagesCheckedAt: now.toISOString() })
			.where(eq(storeInstall.stack, row.stack))
			.run();
	}
	return { checked, updates };
}
