// What is followed at the source of an own template: a newer compose file is found there (nightly, or
// asked for), waits, and is taken when the admin has looked at the difference.
import { errMessage } from '#lib/shared/error-message.js';
import { say } from '#lib/server/notify/text.js';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb, type Db } from '#lib/server/db/index.js';
import { storeTemplate } from '#lib/server/db/schema.js';
import { notify } from '#lib/server/notify/events.js';
import { composeServices } from '#lib/server/docker/stacks.js';
import {
	templateSchema,
	type PendingRules,
	type PendingSource,
	type StoreField,
	type TemplateSourceState,
	type StoreTemplate
} from '#lib/store.js';
import { composeFields, importCompose, listsPort } from './compose-import.js';
import { readSource, type SourceFile } from './source.js';
import {
	getOwnTemplate,
	rowPending,
	rowSource,
	SourceError,
	templateProblem,
	type ImportDeps,
	type OwnTemplateRow
} from './sources.js';

/** Questions of one template, as `templateSchema` takes them. */
const FIELDS_MAX = 30;

const bump = (v: string): string => {
	const p = v.split('.').map(Number);
	while (p.length < 3) p.push(0);
	p[2] += 1;
	return p.join('.');
};

type SourceCheck = 'same' | 'pending' | 'error' | 'skipped';
/** The nightly look and "check now" at one template are one look, whose answer both get. */
const checking = new Map<string, Promise<SourceCheck>>();

/** Reads one template's source again; a changed compose file is kept as `pending`. */
export function checkTemplateSource(
	row: OwnTemplateRow,
	db: Db = getDb(),
	read: ImportDeps['read'] = readSource,
	now = new Date()
): Promise<SourceCheck> {
	const running = checking.get(row.id);
	if (running) return running;
	const run = checkSource(row, db, read, now).finally(() => checking.delete(row.id));
	checking.set(row.id, run);
	return run;
}

async function checkSource(
	row: OwnTemplateRow,
	db: Db,
	read: ImportDeps['read'],
	now: Date
): Promise<SourceCheck> {
	const state = rowSource(row);
	if (!state || state.source.kind === 'image') return 'skipped';
	const src = state.source;
	// The source takes seconds to answer: a template that was edited, updated or made anew under the
	// same name meanwhile is not the one that was looked at, and keeps what it has.
	const save = (next: Partial<TemplateSourceState>, pending?: PendingSource | null): boolean =>
		db
			.update(storeTemplate)
			.set({
				source: JSON.stringify({ ...state, ...next }),
				...(pending !== undefined ? { pending: pending ? JSON.stringify(pending) : null } : {})
			})
			.where(
				and(
					eq(storeTemplate.id, row.id),
					eq(storeTemplate.createdAt, row.createdAt),
					eq(storeTemplate.updatedAt, row.updatedAt),
					sql`${storeTemplate.source} IS ${row.source}`,
					sql`${storeTemplate.pending} IS ${row.pending}`
				)
			)
			.run().changes > 0;
	const at = now.toISOString();
	let file: SourceFile;
	try {
		file = await read(
			src.kind === 'git'
				? {
						kind: 'git',
						repo: src.repo,
						branch: src.branch,
						path: src.path,
						ref: src.ref,
						known: true
					}
				: { kind: 'url', url: src.url }
		);
	} catch (e) {
		return save({ checkedAt: at, error: errMessage(e) }) ? 'error' : 'skipped';
	}
	const pendingNow = rowPending(row);
	// back at the version that was taken: what waited is withdrawn there
	if (file.revision === src.revision)
		return save({ checkedAt: at, error: null }, null) ? 'same' : 'skipped';
	if (file.revision === pendingNow?.revision)
		return save({ checkedAt: at, error: null }) ? 'pending' : 'skipped';
	const got = importCompose(file.compose);
	if (!got.ok) {
		return save({ checkedAt: at, error: got.problems.map((p) => p.code).join(', ') })
			? 'error'
			: 'skipped';
	}
	const template = templateSchema.parse(JSON.parse(row.template));
	if (got.value.compose === template.compose) {
		// a commit that did not touch the file
		const source = { ...src, revision: file.revision };
		return save({ source, checkedAt: at, error: null }, null) ? 'same' : 'skipped';
	}
	const found = { revision: file.revision, compose: got.value.compose, web: got.value.web };
	// Both or neither: the next look finds this revision waiting and says nothing of it any more
	return db.transaction(() => {
		if (!save({ checkedAt: at, error: null }, { ...found, foundAt: at })) return 'skipped';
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
	});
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
 * The questions of a template as the next file asks them. One the file still made the rules of
 * follows it (needed or not, what is filled in, made up or not); what the admin wrote otherwise stays.
 */
export function nextFields(
	t: Pick<StoreTemplate, 'fields' | 'compose'>,
	compose: string
): { fields: StoreField[]; rules: PendingRules } {
	const before = new Map((composeFields(t.compose) ?? []).map((f) => [f.key, f]));
	const now = composeFields(compose) ?? [];
	const known = new Set(t.fields.map((f) => f.key));
	const changed: string[] = [];
	const fields = t.fields.map((f) => {
		const was = before.get(f.key);
		const is = now.find((x) => x.key === f.key);
		if (!was || !is) return f;
		const next = { ...f };
		if (is.required !== was.required && f.required === was.required) next.required = is.required;
		if (is.generate !== was.generate && f.generate === was.generate && f.type === 'password')
			next.generate = is.generate;
		if (is.default !== was.default && f.default === was.default) next.default = is.default;
		if (JSON.stringify(next) !== JSON.stringify(f)) changed.push(f.key);
		return next;
	});
	const added = now.filter((f) => !known.has(f.key));
	return { fields: [...fields, ...added], rules: { added: added.map((f) => f.key), changed } };
}

/** What the waiting version changes in the questions; null: none waits. */
export function pendingRules(row: OwnTemplateRow): PendingRules | null {
	const pending = rowPending(row);
	return pending
		? nextFields(templateSchema.parse(JSON.parse(row.template)), pending.compose).rules
		: null;
}

/**
 * Takes the compose file waiting at the source: its new variables become questions, the ones that
 * are there follow it (`nextFields`), the version goes up one patch so installed copies are offered the
 * update, and the source moves to the new revision. `revision` is the one the admin looked at.
 */
export function applyPending(id: string, revision: string, db: Db = getDb()): StoreTemplate {
	const row = getOwnTemplate(id, db);
	if (!row) throw new SourceError('not_found', 'template not found');
	const pending = rowPending(row);
	const state = rowSource(row);
	if (!pending || !state || state.source.kind === 'image')
		throw new SourceError('no_pending', 'nothing waits at the source');
	if (pending.revision !== revision)
		throw new SourceError('changed', 'another version waits by now');
	const t = templateSchema.parse(JSON.parse(row.template));
	const services = composeServices(pending.compose);
	// a port the file gave and has no more follows the file; one the admin chose stays
	const { web: now } = t;
	const moved =
		now &&
		pending.web?.service === now.service &&
		listsPort(t.compose, now.service, now.port) &&
		!listsPort(pending.compose, now.service, now.port);
	const web =
		t.web && services.includes(t.web.service) && !moved
			? t.web
			: pending.web
				? { ...pending.web, domain: t.web?.domain ?? 'optional' }
				: undefined;
	let { fields } = nextFields(t, pending.compose);
	if (fields.length > FIELDS_MAX) {
		// room is made by questions nothing asks for any more, never by leaving out new ones unseen
		const rest = JSON.stringify({ ...t, fields: [], compose: pending.compose });
		fields = fields.filter((f) => rest.includes(f.key));
		if (fields.length > FIELDS_MAX) throw new SourceError('fields', 'more than 30 questions');
	}
	const next = templateSchema.parse({
		...t,
		version: bump(t.version),
		fields,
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
