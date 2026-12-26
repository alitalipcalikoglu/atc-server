// The admin's own store templates: written in the panel, or imported from a source (an image, a Git
// repository, a compose file at an address) and followed there. The daily check reads each source
// again; a changed compose file waits as `pending` until the admin looks at the difference and
// takes it, so nothing on the server changes on its own.
import { errMessage } from '#lib/shared/error-message.js';
import { say } from '#lib/server/notify/text.js';
import { eq, isNotNull } from 'drizzle-orm';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { storeTemplate } from '#lib/server/db/schema.js';
import { notify } from '#lib/server/notify/events.js';
import { composeServices } from '#lib/server/docker/stacks.js';
import {
	STORE_ID,
	templateSchema,
	templateSourceSchema,
	type PendingSource,
	type StoreField,
	type StoreTemplate,
	type TemplateSource,
	type TemplateSourceState
} from '#lib/store.js';
import { addExpose, composeFields, importCompose, type ComposeProblem } from './compose-import.js';
import {
	parseSource,
	readSource,
	SourceFetchError,
	sourceName,
	type SourceFile,
	type SourceRef
} from './source.js';

export const OWN_TEMPLATES_MAX = 100;

export class SourceError extends Error {
	constructor(
		readonly code: 'exists' | 'limit' | 'not_found' | 'no_pending',
		message: string
	) {
		super(message);
	}
}

/** The source could not be made into a template: why, for the admin. */
export class ImportError extends Error {
	constructor(
		readonly reason:
			| { code: 'address' }
			| { code: 'fetch'; fetch: SourceFetchError['code']; detail: string }
			| { code: 'compose'; problems: ComposeProblem[] }
			| { code: 'image'; detail: string }
			| { code: 'arch'; architectures: string[] }
	) {
		super(reason.code);
	}
}

/** What a template needs beyond its schema: the web service is one of the compose services. */
export function templateProblem(t: StoreTemplate): string | null {
	const services = composeServices(t.compose);
	if (services.length === 0) return 'the compose file defines no services';
	if (t.web && !services.includes(t.web.service))
		return `web.service ${t.web.service} is not a compose service`;
	return null;
}

// ---- own templates -----------------------------------------------------------------------------

export type OwnTemplateRow = typeof storeTemplate.$inferSelect;

const readJson = <T>(text: string | null): T | null => {
	if (!text) return null;
	try {
		return JSON.parse(text) as T;
	} catch {
		return null;
	}
};
export const rowSource = (r: OwnTemplateRow): TemplateSourceState | null => {
	const s = readJson<TemplateSourceState>(r.source);
	return s && templateSourceSchema.safeParse(s.source).success ? s : null;
};
export const rowPending = (r: OwnTemplateRow): PendingSource | null =>
	readJson<PendingSource>(r.pending);

export function listOwnTemplates(
	db: Db = getDb()
): { row: OwnTemplateRow; template: StoreTemplate }[] {
	return db
		.select()
		.from(storeTemplate)
		.orderBy(storeTemplate.id)
		.all()
		.flatMap((row) => {
			const t = templateSchema.safeParse(JSON.parse(row.template));
			return t.success ? [{ row, template: t.data }] : [];
		});
}

export const getOwnTemplate = (id: string, db: DbOrTx = getDb()): OwnTemplateRow | undefined =>
	db.select().from(storeTemplate).where(eq(storeTemplate.id, id)).get();

/**
 * `previousId` is the template being edited (its id may change); without it a new one. An edit
 * keeps the source it was imported from and what waits there; a new one may bring its source.
 */
export function saveOwnTemplate(
	t: StoreTemplate,
	previousId: string | null,
	db: Db = getDb(),
	source: TemplateSource | null = null
): void {
	const clash = getOwnTemplate(t.id, db);
	if (clash && t.id !== previousId) throw new SourceError('exists', `template ${t.id} exists`);
	const now = new Date().toISOString();
	db.transaction((tx) => {
		if (previousId) {
			const old = getOwnTemplate(previousId, tx);
			if (!old) throw new SourceError('not_found', 'template not found');
			tx.delete(storeTemplate).where(eq(storeTemplate.id, previousId)).run();
			tx.insert(storeTemplate)
				.values({
					id: t.id,
					template: JSON.stringify(t),
					source: old.source,
					pending: old.pending,
					createdAt: old.createdAt,
					updatedAt: now
				})
				.run();
		} else {
			if (tx.select().from(storeTemplate).all().length >= OWN_TEMPLATES_MAX)
				throw new SourceError('limit', 'too many templates');
			const state: TemplateSourceState | null = source
				? { source, checkedAt: now, error: null }
				: null;
			tx.insert(storeTemplate)
				.values({
					id: t.id,
					template: JSON.stringify(t),
					source: state ? JSON.stringify(state) : null,
					createdAt: now,
					updatedAt: now
				})
				.run();
		}
	});
}

export function removeOwnTemplate(id: string, db: Db = getDb()): void {
	db.delete(storeTemplate).where(eq(storeTemplate.id, id)).run();
}

// ---- import --------------------------------------------------------------------------------------

/** What the image's registry says, as the agent reads it (`docker.image.config`). */
export type ImageFacts = {
	supported: boolean;
	architectures: string[];
	ports: { port: number; proto: 'tcp' | 'udp' }[];
	volumes: string[];
};

export type ImportDeps = {
	read: (src: Exclude<SourceRef, { kind: 'image' }>) => Promise<SourceFile>;
	image: (image: string) => Promise<ImageFacts>;
};

const slug = (s: string): string =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/, '');

/** A free template id from a name: `notes`, else `notes-2`, `notes-3`… */
function freeId(name: string, db: Db): string {
	let base = slug(name);
	if (!STORE_ID.test(base)) base = `app-${base}`.slice(0, 36).replace(/-+$/, '');
	if (!STORE_ID.test(base)) base = 'app';
	for (let n = 1; n < 1000; n++) {
		const id = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
		if (!getOwnTemplate(id, db)) return id;
	}
	return `${base.slice(0, 30)}-${Date.now().toString(36)}`;
}

const COLORS = [
	'#2563eb',
	'#7c3aed',
	'#db2777',
	'#ea580c',
	'#16a34a',
	'#0891b2',
	'#4f46e5',
	'#b45309'
];
const colorOf = (name: string): string =>
	COLORS[[...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

const titleOf = (name: string): string =>
	name
		.split(/[-_.\s]+/)
		.filter(Boolean)
		.map((w) => w[0].toUpperCase() + w.slice(1))
		.join(' ')
		.slice(0, 60) || 'App';

/** A compose file for an image: its exposed ports and volumes, nothing else guessed. */
export function imageCompose(
	image: string,
	service: string,
	facts: ImageFacts
): { compose: string; web: { service: string; port: number } | null } {
	const tcp = facts.ports.filter((p) => p.proto === 'tcp').map((p) => p.port);
	const udp = facts.ports.filter((p) => p.proto === 'udp').map((p) => p.port);
	const names = new Map<string, string>();
	for (const path of facts.volumes.slice(0, 20)) {
		let name = slug(path.split('/').filter(Boolean).pop() ?? '') || 'data';
		while ([...names.values()].includes(name)) name = `${name}-2`;
		names.set(path, name);
	}
	const lines = [
		'services:',
		`  ${service}:`,
		`    image: ${image}`,
		'    restart: unless-stopped'
	];
	if (tcp.length) lines.push('    expose:', ...tcp.map((p) => `      - '${p}'`));
	if (udp.length) lines.push('    ports:', ...udp.map((p) => `      - '${p}:${p}/udp'`));
	if (names.size) {
		lines.push('    volumes:', ...[...names].map(([path, n]) => `      - ${n}:${path}`));
		lines.push('volumes:', ...[...names.values()].map((n) => `  ${n}:`));
	}
	return { compose: `${lines.join('\n')}\n`, web: tcp.length ? { service, port: tcp[0] } : null };
}

export type TemplateDraft = { template: StoreTemplate; source: TemplateSource };

/**
 * A template made from a source address, not stored yet: the admin reviews it in the editor. The
 * description names the source in the admin's language.
 */
export async function draftFromSource(
	input: string,
	describe: (address: string) => { en: string; tr: string },
	deps: ImportDeps,
	db: Db = getDb()
): Promise<TemplateDraft> {
	const src = parseSource(input);
	if (!src) throw new ImportError({ code: 'address' });
	const name = sourceName(src);
	const id = freeId(name, db);
	let compose: string;
	let web: StoreTemplate['web'];
	let fields: StoreField[] = [];
	let source: TemplateSource;
	if (src.kind === 'image') {
		let facts: ImageFacts;
		try {
			facts = await deps.image(src.image);
		} catch (e) {
			throw new ImportError({ code: 'image', detail: errMessage(e) });
		}
		if (!facts.supported)
			throw new ImportError({ code: 'arch', architectures: facts.architectures });
		const made = imageCompose(src.image, slug(name) || 'app', facts);
		compose = made.compose;
		web = made.web ? { ...made.web, domain: 'optional' } : undefined;
		source = { kind: 'image', image: src.image };
	} else {
		let file: SourceFile;
		try {
			file = await deps.read(src);
		} catch (e) {
			if (e instanceof SourceFetchError)
				throw new ImportError({ code: 'fetch', fetch: e.code, detail: e.message });
			throw e;
		}
		const got = importCompose(file.compose);
		if (!got.ok) throw new ImportError({ code: 'compose', problems: got.problems });
		compose = got.value.compose;
		web = got.value.web ? { ...got.value.web, domain: 'optional' } : undefined;
		fields = got.value.fields;
		// no port in the file (another file of the project publishes it): the image says which
		for (const [service, image] of Object.entries(got.value.images).slice(0, 3)) {
			if (web || image.includes('$')) break;
			const port = await deps
				.image(image)
				.then((f) => f.ports.find((p) => p.proto === 'tcp')?.port)
				.catch(() => undefined);
			if (port) {
				compose = addExpose(compose, service, port);
				web = { service, port, domain: 'optional' };
			}
		}
		source =
			src.kind === 'git'
				? {
						kind: 'git',
						repo: src.repo,
						branch: file.branch ?? src.branch ?? 'HEAD',
						path: file.path ?? src.path ?? 'compose.yaml',
						revision: file.revision
					}
				: { kind: 'url', url: src.url, revision: file.revision };
	}
	const parsed = templateSchema.safeParse({
		id,
		name: titleOf(name),
		description: describe(
			source.kind === 'image' ? source.image : source.kind === 'git' ? source.repo : source.url
		),
		category: 'other',
		version: '1.0.0',
		color: colorOf(name),
		...(source.kind === 'git' ? { website: source.repo } : {}),
		fields,
		...(web ? { web } : {}),
		compose
	});
	// a file the schema cannot take (too long, odd names) is still shown in the editor to fix
	const template = parsed.success
		? parsed.data
		: ({
				id,
				name: titleOf(name),
				description: describe(input),
				category: 'other',
				version: '1.0.0',
				color: colorOf(name),
				fields,
				web,
				compose
			} as StoreTemplate);
	return { template, source };
}

// ---- following the source -------------------------------------------------------------------------

const bump = (v: string): string => {
	const p = v.split('.').map(Number);
	while (p.length < 3) p.push(0);
	p[2] += 1;
	return p.join('.');
};

/** Reads one template's source again; a changed compose file is kept as `pending`. */
export async function checkTemplateSource(
	row: OwnTemplateRow,
	db: Db = getDb(),
	read: ImportDeps['read'] = readSource,
	now = new Date()
): Promise<'same' | 'pending' | 'error' | 'skipped'> {
	const state = rowSource(row);
	if (!state || state.source.kind === 'image') return 'skipped';
	const src = state.source;
	const save = (next: Partial<TemplateSourceState>, pending?: PendingSource | null) =>
		db
			.update(storeTemplate)
			.set({
				source: JSON.stringify({ ...state, ...next }),
				...(pending !== undefined ? { pending: pending ? JSON.stringify(pending) : null } : {})
			})
			.where(eq(storeTemplate.id, row.id))
			.run();
	const at = now.toISOString();
	let file: SourceFile;
	try {
		file = await read(
			src.kind === 'git'
				? { kind: 'git', repo: src.repo, branch: src.branch, path: src.path }
				: { kind: 'url', url: src.url }
		);
	} catch (e) {
		save({ checkedAt: at, error: errMessage(e) });
		return 'error';
	}
	const pendingNow = rowPending(row);
	if (file.revision === src.revision || file.revision === pendingNow?.revision) {
		save({ checkedAt: at, error: null });
		return pendingNow ? 'pending' : 'same';
	}
	const got = importCompose(file.compose);
	if (!got.ok) {
		save({ checkedAt: at, error: got.problems.map((p) => p.code).join(', ') });
		return 'error';
	}
	const template = templateSchema.parse(JSON.parse(row.template));
	if (got.value.compose === template.compose) {
		// a commit that did not touch the file
		save({ source: { ...src, revision: file.revision }, checkedAt: at, error: null }, null);
		return 'same';
	}
	save(
		{ checkedAt: at, error: null },
		{ revision: file.revision, compose: got.value.compose, web: got.value.web, foundAt: at }
	);
	notify(
		'store.update',
		{
			key: `template:${row.id}`,
			severity: 'info',
			title: say('template_update', { name: template.name, id: row.id }),
			body: src.kind === 'git' ? `${src.repo} ${file.revision.slice(0, 12)}` : src.url,
			data: { template: row.id, revision: file.revision }
		},
		{ db }
	);
	return 'pending';
}

/** Every followed source, one after another; a failing one only records its error. */
export async function checkTemplateSources(
	db: Db = getDb(),
	read: ImportDeps['read'] = readSource
): Promise<number> {
	let pending = 0;
	for (const row of db.select().from(storeTemplate).where(isNotNull(storeTemplate.source)).all())
		if ((await checkTemplateSource(row, db, read)) === 'pending') pending++;
	return pending;
}

/**
 * Takes the compose file waiting at the source: its new variables become questions (the ones the
 * admin wrote stay as written), the version goes up one patch so installed copies are offered the
 * update, and the source moves to the new revision.
 */
export function applyPending(id: string, db: Db = getDb()): StoreTemplate {
	const row = getOwnTemplate(id, db);
	if (!row) throw new SourceError('not_found', 'template not found');
	const pending = rowPending(row);
	const state = rowSource(row);
	if (!pending || !state || state.source.kind === 'image')
		throw new SourceError('no_pending', 'nothing waits at the source');
	const t = templateSchema.parse(JSON.parse(row.template));
	const known = new Set(t.fields.map((f) => f.key));
	const added = (composeFields(pending.compose) ?? []).filter((f) => !known.has(f.key));
	const services = composeServices(pending.compose);
	const web =
		t.web && services.includes(t.web.service)
			? t.web
			: pending.web
				? { ...pending.web, domain: t.web?.domain ?? 'optional' }
				: undefined;
	const next = templateSchema.parse({
		...t,
		version: bump(t.version),
		fields: [...t.fields, ...added].slice(0, 30),
		...(web ? { web } : { web: undefined }),
		compose: pending.compose
	});
	const problem = templateProblem(next);
	if (problem) throw new SourceError('not_found', problem);
	const source = { ...state.source, revision: pending.revision };
	db.update(storeTemplate)
		.set({
			template: JSON.stringify(next),
			source: JSON.stringify({ ...state, source, error: null }),
			pending: null,
			updatedAt: new Date().toISOString()
		})
		.where(eq(storeTemplate.id, id))
		.run();
	return next;
}
