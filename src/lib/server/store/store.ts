// The app store: templates from two sources (built in, and the admin's own: written or imported)
// installed as compose stacks. The answers live in the stack's `.env` (0600) and, encrypted with
// APP_KEY, in `store_install`, so an update can write the file again with the template's new version.
import { createHash } from 'node:crypto';
import { agent } from '#lib/server/agent/client.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { stack, storeInstall, storeKept } from '#lib/server/db/schema.js';
import { listVolumes, shownContainers } from '#lib/server/docker/docker.js';
import { type ImagePins, stackPins } from '#lib/server/docker/image-pins.js';
import { keptCopies } from '#lib/server/docker/stack-plan.js';
import {
	createStack,
	deleteStack,
	dropStack,
	getStack,
	learnCopies,
	listStacks,
	readCompose,
	resolvedCompose,
	STACK_JOB,
	stackJob,
	type StackRow
} from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { errMessage } from '#lib/shared/error-message.js';
import { needHeavyPlace } from '#lib/server/platform/heavy-jobs.js';
import { follow, type Job, runningJob, startJob } from '#lib/server/platform/jobs.js';
import { resolveContainerSites } from '#lib/server/sites/container-sites.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { openDoors } from '#lib/server/store/open-doors.js';
import { closeNew, gateOf } from '#lib/server/sites/gate.js';
import { createSite, deleteSite, getSite } from '#lib/server/sites/sites.js';
import { exitCode } from '#lib/server/notify/crashes.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import {
	envFile,
	openAnswers,
	panelValues,
	resolveAnswers,
	setInFile
} from '#lib/server/store/answers.js';
import { journalOf } from '#lib/server/store/update-journal.js';
import { readShape, shapeOf } from '#lib/server/store/web-target.js';
import {
	allTemplates,
	findTemplate,
	reviewOf,
	type SourcedTemplate,
	templateRef
} from '#lib/server/store/templates.js';
import {
	answerProblems,
	fillIn,
	localText,
	newerVersion,
	type StoreInstallState,
	type StoreInstallView,
	type StoreSource,
	type StoreTemplate
} from '#lib/store.js';
import { eq } from 'drizzle-orm';

export const STORE_JOB = 'store';
/** An install, update or stack job of `stack` that is still at work; none: undefined. */
export const storeWorkRunning = (stack: string): Job | undefined =>
	runningJob(`${STORE_JOB}.install:${stack}`) ??
	runningJob(`${STORE_JOB}.update:${stack}`) ??
	runningJob(`${STACK_JOB}:${stack}`);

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
			/** A change of it did not end, and its way back did not work: that comes first. */
			| 'unfinished'
			| 'old_data'
			| 'open_ports',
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

export const readValues = (row: InstallRow): Record<string, string> =>
	JSON.parse(decryptSecret(row.valuesEnc)) as Record<string, string>;

export type InstallInput = {
	ref: string;
	stack: string;
	domain: string | null;
	/** The site gets a certificate (HTTPS) or stays plain HTTP. */
	https: boolean;
	answers: Record<string, string>;
	/** The site opens to the administrator alone at first. */
	gate?: boolean;
};
export type InstallResult = {
	job: Job;
	stack: string;
	notes: string;
	/** Generated passwords, shown once. */
	secrets: { key: string; label: string; value: string }[];
	/** The site's address with its scheme, when a domain was given. */
	site: string | null;
	/** Its record, and the link that opens it while it is open to the administrator alone. */
	siteId: string | null;
	gate: string | null;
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
/** A gate at the site keeps nobody out of an app whose ports the server hands on by itself. */
export async function noOtherWayIn(row: Pick<StackRow, 'name' | 'dir'>): Promise<void> {
	const doors = openDoors(await resolvedCompose(row));
	if (doors.length) throw new StoreError('open_ports', doors.join(', '));
}
/** Makes the site of an app: its domain leads to the web service of the stack. */
export const siteFor = (
	t: StoreTemplate,
	stackName: string,
	domain: string,
	https: boolean,
	gate: boolean,
	db: Db
): SiteRow => {
	const row = createSite(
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
	if (gate) closeNew(row.id, db);
	return getSite(row.id, db) ?? row;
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
	const kind = `${STORE_JOB}.install:${input.stack}` as const;
	// before anything is made: with the line of heavy work full the job could not start, and the
	// stack, the site and the record stayed behind with passwords nobody was shown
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
	const env = envFile({
		...setInFile(t.compose, values),
		...panelValues(input.stack, domain, input.https)
	});
	// the stack first: its validation rejects a template the agent does not allow before a site exists
	const row = await createStack(input.stack, t.compose, env);
	let site: SiteRow | null = null;
	let job: Job;
	try {
		if (domain && t.web && input.gate) await noOtherWayIn(row);
		if (domain && t.web) {
			try {
				site = siteFor(t, input.stack, domain, input.https, input.gate === true, db);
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
				shape: shapeOf(t),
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
		siteId: site?.id ?? null,
		gate: gateOf(site)?.link ?? null,
		kept: old.values !== null
	};
}

/** Writes down the digests the stack's images run with; nothing is lost when they cannot be read. */
export async function recordPins(name: string, db: Db): Promise<void> {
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

export const siteDomain = (row: InstallRow, db: Db): string | null => {
	const s = row.siteId ? getSite(row.siteId, db) : undefined;
	return s ? (parseDomains(s)[0] ?? null) : null;
};
/** Whether the install's site serves HTTPS now (it may have been switched since). */
export const siteHttps = (row: InstallRow, db: Db): boolean => {
	const s = row.siteId ? getSite(row.siteId, db) : undefined;
	return s ? s.tls !== 'none' : true;
};

/** The address of the install's site as the app is to know it; empty without one. */
export const siteAddress = (row: InstallRow, db: Db): string =>
	panelValues(row.stack, siteDomain(row, db), siteHttps(row, db)).ATC_URL;
/** Sites somebody made for the web service of this install and the panel did not tie to it. */
export const looseSites = (row: InstallRow, t: Pick<StoreTemplate, 'web'>, db: Db): SiteRow[] =>
	t.web
		? listSites(db).filter((s) => s.kind === 'container' && s.container === webRef(row.stack, t))
		: [];

/**
 * The containers of a stack without the ones whose work is over: a first step the others wait for
 * (`service_completed_successfully`) that ended well. Counted as stopped, the app was never whole.
 */
export function stillWanted<T extends Pick<DockerContainer, 'labels' | 'status'>>(own: T[]): T[] {
	const awaited = new Set(
		own.flatMap((c) =>
			(c.labels['com.docker.compose.depends_on'] ?? '')
				.split(',')
				.map((d) => d.split(':'))
				.filter(([, condition]) => condition === 'service_completed_successfully')
				.map(([service]) => service)
		)
	);
	return own.filter(
		(c) => !awaited.has(c.labels['com.docker.compose.service'] ?? '') || exitCode(c.status) !== 0
	);
}

/** How an app stands by its containers; null: Docker did not say. `copies`: see `keptCopies`. */
export function installState(
	all: Pick<DockerContainer, 'labels' | 'status' | 'state'>[] | null,
	copies: Record<string, number> | null
): Exclude<StoreInstallState, 'busy' | 'unfinished'> {
	if (all === null) return 'unknown';
	const own = stillWanted(all);
	const up = own.filter((c) => c.state === 'running');
	const over = all.filter((c) => !own.includes(c));
	if (up.length === 0) return 'stopped';
	const serviceOf = (c: (typeof own)[number]): string =>
		c.labels['com.docker.compose.service'] ?? '';
	// a copy whose work is over counts as there, the ones that were never made do not
	const short = Object.entries(copies ?? {}).some(
		([service, n]) => [...up, ...over].filter((c) => serviceOf(c) === service).length < n
	);
	if (short || up.length < own.length) return 'partial';
	if (up.some((c) => c.status.includes('(unhealthy)'))) return 'unhealthy';
	return up.some((c) => c.status.includes('(health: starting)')) ? 'starting' : 'running';
}

export async function installViews(db: Db = getDb()): Promise<StoreInstallView[]> {
	const rows = listInstalls(db);
	if (rows.length === 0) return [];
	const templates = allTemplates(db);
	const containers = await shownContainers().catch(() => null);
	const stacks = new Map(listStacks(db).map((s) => [s.name, s]));
	// is the file still the one the panel wrote?
	const changed = new Set<string>();
	const edits = new Map<string, { before: string; after: string }>();
	await Promise.all(
		rows.map(async (r) => {
			const t = templates.find(
				(x) =>
					templateRef(x.source, x.template.id) ===
					templateRef(r.source as StoreSource, r.templateId)
			)?.template;
			if (r.fileHash === null) return;
			const now = await readCompose(getStack(r.stack)).catch(() => null);
			if (now === null || !editedByHand(r, now)) return;
			changed.add(r.stack);
			// only where a new version would replace it is the difference shown
			if (t && newerVersion(t.version, r.version))
				edits.set(r.stack, { before: now, after: t.compose });
		})
	);
	return rows.map((r) => {
		const ref = templateRef(r.source as StoreSource, r.templateId);
		const t = templates.find((x) => templateRef(x.source, x.template.id) === ref)?.template;
		const own = containers?.filter((c) => c.composeProject === r.stack) ?? null;
		const update = t && newerVersion(t.version, r.version) ? t.version : null;
		const domain = siteDomain(r, db);
		const row = stacks.get(r.stack);
		const copies = keptCopies(row, own ?? []);
		if (row && own?.length && copies === null) learnCopies(row);
		const journal = journalOf(r);
		return {
			stack: r.stack,
			ref,
			name: r.name,
			color: r.color,
			version: r.version,
			update,
			imageUpdate: r.imageUpdate,
			orphan: !t,
			state: storeWorkRunning(r.stack)
				? 'busy'
				: journal
					? 'unfinished'
					: installState(own, copies),
			unfinished: journal && (journal.address ? 'address' : 'update'),
			asks: t && update ? openAnswers(t, readValues(r), readShape(r)?.inAddress) : [],
			site: r.siteId && domain ? { id: r.siteId, domain, https: siteHttps(r, db) } : null,
			web: t?.web
				? {
						httpsRequired: t.web.https === 'required',
						// a site made by hand for this app is offered first
						offer: domain ? '' : (looseSites(r, t, db).flatMap(parseDomains)[0] ?? ''),
						unclaimed: t.web.unclaimed ?? null
					}
				: null,
			addressOld: domain !== null && r.siteUrl !== null && r.siteUrl !== siteAddress(r, db),
			pinned: r.pinned !== null,
			installedAt: r.createdAt,
			review: t ? reviewOf(r.source as StoreSource, t) : [],
			changed: changed.has(r.stack),
			edited: edits.get(r.stack) ?? null
		};
	});
}

/** What an update of this install asks first (`openAnswers`); null: there is no new version. */
export function updateQuestions(
	row: InstallRow,
	db: Db = getDb()
): Pick<StoreTemplate, 'fields' | 'compose'> | null {
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	if (!t || !newerVersion(t.version, row.version)) return null;
	return {
		fields: openAnswers(t, readValues(row), readShape(row)?.inAddress),
		compose: t.compose
	};
}

export const savedPins = (row: Pick<InstallRow, 'images'>): ImagePins =>
	row.images ? (JSON.parse(row.images) as ImagePins) : {};

/** Whether the compose file of an install is no longer the one the panel wrote. */
export const editedByHand = (row: Pick<InstallRow, 'fileHash'>, compose: string): boolean =>
	row.fileHash !== null && fileHash(compose) !== row.fileHash;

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
