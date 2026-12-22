// The app store: templates from two sources (built in, and the admin's own: written or imported)
// installed as compose stacks. The answers live in the stack's `.env` (0600) and, encrypted with
// APP_KEY, in `store_install`, so an update can write the file again with the template's new version.
import { say } from '#lib/server/notify/text.js';
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { appName } from '#lib/brand.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting } from '#lib/server/settings.js';
import { stack, storeInstall, storeTemplate } from '#lib/server/db/schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { listContainers } from '#lib/server/docker.js';
import { agent } from '#lib/server/agent/client.js';
import { notify } from '#lib/server/notify/events.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { checkTemplateSources } from '#lib/server/store/sources.js';
import { notPinned, pinImages, reviewCompose } from '#lib/server/store/compose-import.js';
import { stackPins, type ImagePins } from '#lib/server/image-pins.js';
import { follow, runningJob, startJob, type Job } from '#lib/server/jobs.js';
import { listRepos } from '#lib/server/backup-repos.js';
import { runBackup } from '#lib/server/backups.js';
import {
	applyCaddy,
	createSite,
	deleteSite,
	domainConflicts,
	panelSite,
	listSites,
	getSite,
	parseDomains,
	type SiteRow
} from '#lib/server/sites.js';
import { resolveContainerSites } from '#lib/server/container-sites.js';
import {
	createStack,
	deleteStack,
	getStack,
	MAX_COMPOSE_BYTES,
	readCompose,
	STACK_ENV,
	stackImages,
	stackJob,
	updateStack,
	type StackRow,
	STACK_JOB
} from '#lib/server/stacks.js';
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
	source === 'custom' ? reviewCompose(t.compose) : [];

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

// ---- installs ----------------------------------------------------------------------------------

export type InstallRow = typeof storeInstall.$inferSelect;
export class StoreError extends Error {
	constructor(
		readonly code: 'not_found' | 'exists' | 'answers' | 'domain' | 'domain_taken' | 'running',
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
	ATC_URL: domain ? `${https ? 'https' : 'http'}://${domain}` : ''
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
		const v = (given[f.key] ?? previous[f.key] ?? '').trim();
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
};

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
	const { values, generated } = resolveAnswers(t, input.answers);
	const domain = t.web ? input.domain : null;
	// a domain another site or the panel uses is said before anything is made
	if (domain && domainConflicts([domain], listSites(db), undefined, panelSite(), db).length)
		throw new StoreError('domain_taken', domain);
	const env = envFile({ ...values, ...panelValues(input.stack, domain, input.https) });
	// the stack first: its validation rejects a template the agent does not allow before a site exists
	const row = await createStack(input.stack, t.compose, env);
	let site: SiteRow | null = null;
	if (domain && t.web) {
		try {
			site = createSite(
				{
					name: `${t.name} (${input.stack})`,
					domains: [domain],
					kind: 'container',
					container: `${input.stack}/${t.web.service}`,
					containerPort: t.web.port,
					tls: input.https ? 'auto' : 'none',
					spa: false
				},
				db
			);
			await applyCaddy();
		} catch (e) {
			if (site) deleteSite(site.id, db);
			deleteStack(row, false, { forget: true });
			throw new StoreError('domain', e instanceof Error ? e.message : String(e));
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
			createdAt: now,
			updatedAt: now
		})
		.run();
	const job = startJob(
		`${STORE_JOB}.install:${input.stack}`,
		async (emit) => {
			await follow(stackJob(row, 'up'), emit);
			if (site) await resolveContainerSites().then(() => applyCaddy());
			await recordPins(input.stack, db);
			return { ok: true };
		},
		{ exclusive: true }
	);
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
		site: domain ? panelValues(input.stack, domain, input.https).ATC_URL : null
	};
}

/** Writes down the digests the stack's images run with; nothing is lost when they cannot be read. */
async function recordPins(name: string, db: Db): Promise<void> {
	const pins = await stackPins(name).catch(() => ({}));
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

export async function installViews(db: Db = getDb()): Promise<StoreInstallView[]> {
	const rows = listInstalls(db);
	if (rows.length === 0) return [];
	const templates = allTemplates(db);
	const containers = await listContainers(true).catch(() => []);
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
			state: up === 0 ? 'stopped' : up < own.length ? 'partial' : 'running',
			site: r.siteId && domain ? { id: r.siteId, domain } : null,
			installedAt: r.createdAt,
			review: t ? reviewOf(r.source as StoreSource, t) : []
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
	/** Validates and writes the files. */
	write: (compose: string, env: string) => Promise<void>;
	/** `update` pulls and recreates; `up` brings the written file up without pulling first. */
	run: (verb: 'update' | 'up') => Job;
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
			env: await read(`${stackRow.dir}/${STACK_ENV}`).catch(() => '')
		}),
		pins: () => stackPins(row.stack),
		write: (compose, env) => updateStack(stackRow, compose, env),
		run: (verb) => stackJob(stackRow, verb),
		resolved: () => stackImages(stackRow)
	};
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const savedPins = (row: Pick<InstallRow, 'images'>): ImagePins =>
	row.images ? (JSON.parse(row.images) as ImagePins) : {};

/**
 * Backs up first when asked (the stack and the panel's records, to every repository), then writes
 * the new template version with the kept answers and pulls and starts it. A backup that did not end
 * complete stops the update before anything changes. When the update fails, the previous compose
 * file and `.env` come back with the previous images pinned by digest and the stack is brought up
 * again; the job fails and says whether the way back worked.
 */
export function updateInstall(
	row: InstallRow,
	backupFirst: boolean,
	db: Db = getDb(),
	steps?: UpdateSteps
): Job {
	const found = findTemplate(templateRef(row.source as StoreSource, row.templateId), db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	return startJob(
		`${STORE_JOB}.update:${row.stack}`,
		async (emit) => {
			if (backupFirst) {
				emit('== backup');
				// the stack and the panel's records: enough to come back to, without copying the server.
				// A partial backup fails its job too: an incomplete one is not one to come back to
				await follow(s.backup(), emit).catch((e: unknown) => {
					throw new Error(`backup not complete, nothing was changed: ${errorText(e)}`, {
						cause: e
					});
				});
			}
			const { values } = resolveAnswers(t, {}, readValues(row));
			const env = envFile({
				...values,
				...panelValues(row.stack, siteDomain(row, db), siteHttps(row, db))
			});
			// the way back: the files as they are and the exact images running now
			const before = await s.current();
			const pins = {
				...savedPins(row),
				...(await s.pins().catch((e: unknown) => {
					emit(`-- the running images could not be read: ${errorText(e)}`);
					return {};
				}))
			};
			emit(`== ${t.name} ${row.version} → ${t.version}`);
			try {
				await s.write(t.compose, env);
				await follow(s.run('update'), emit);
			} catch (e) {
				emit(`!! update failed: ${errorText(e)}`);
				emit(`== rollback to ${row.version}`);
				try {
					const services = Object.keys(pins);
					if (services.length)
						emit(`-- images pinned: ${services.map((k) => `${k} ${pins[k]}`).join(', ')}`);
					const pinned = pinImages(before.compose, pins);
					// review: a service left on its tag would start the version that just failed
					if (pinned.missed.length > 0)
						throw new Error(`images not pinned: ${pinned.missed.join(', ')}`, { cause: e });
					await s.write(pinned.yaml, before.env);
					// compose's own reading of it: what the line reader missed is found here
					const wrong = notPinned((await s.resolved()) ?? {}, pins);
					if (wrong.length > 0)
						throw new Error(`images not pinned: ${wrong.join(', ')}`, { cause: e });
					await follow(s.run('up'), emit);
				} catch (back) {
					throw new Error(
						`update failed (${errorText(e)}) and the rollback failed too: ${errorText(back)}`,
						{ cause: back }
					);
				}
				throw new Error(
					`update failed and was rolled back to ${row.version} with its previous images: ${errorText(e)}`,
					{ cause: e }
				);
			}
			const now = await s.pins().catch(() => ({}));
			db.update(storeInstall)
				.set({
					version: t.version,
					color: t.color,
					valuesEnc: encryptSecret(JSON.stringify(values)),
					// the images were just pulled
					imageUpdate: false,
					images: Object.keys(now).length ? JSON.stringify(now) : null,
					updatedAt: new Date().toISOString()
				})
				.where(eq(storeInstall.stack, row.stack))
				.run();
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/**
 * `down` (with the volumes when asked), then the site made at install and the files. An app that
 * cannot be stopped keeps its site and its place in the store.
 */
export function removeInstall(row: InstallRow, removeData: boolean, db: Db = getDb()): Job {
	return deleteStack(getStack(row.stack), removeData, {
		removed: async () => {
			// the site and the store record go together: a stop between them would leave a record
			// whose site is gone, or a site whose app is gone
			db.transaction(() => {
				if (row.siteId && getSite(row.siteId, db)) deleteSite(row.siteId, db);
				db.delete(storeInstall).where(eq(storeInstall.stack, row.stack)).run();
			});
			if (row.siteId) await applyCaddy();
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
		agent.call('docker.image.updates', { images }, { timeoutMs: 120_000 })
): Promise<{ checked: number; updates: number }> {
	await sources(db).catch(() => undefined);
	const installs = listInstalls(db).map((row) => {
		const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
		return { row, images: t ? composeImages(t.compose).slice(0, 50) : [] };
	});
	const unique = [...new Set(installs.flatMap((i) => i.images))];
	const answers = new Map<string, OpResult<'docker.image.updates'>['images'][number]>();
	for (let i = 0; i < unique.length; i += IMAGES_PER_CALL) {
		const r = await ask(unique.slice(i, i + IMAGES_PER_CALL)).catch(() => null);
		for (const a of r?.images ?? []) answers.set(a.image, a);
	}
	let checked = 0;
	let updates = 0;
	for (const { row, images } of installs) {
		// a registry that did not answer says nothing about its image
		const known = images.flatMap((i) => {
			const a = answers.get(i);
			return a && a.error === null ? [a] : [];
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
