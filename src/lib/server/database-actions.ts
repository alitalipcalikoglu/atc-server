// Form-action bodies of /databases and /databases/[id]: parse, run through the databases service,
// audit. Pages re-export the ones they need.
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import {
	connectionInfo,
	createDatabase,
	databaseInput,
	deleteDatabaseRow,
	deleteDump,
	destroyDatabase,
	dumpDatabase,
	dumpJobKind,
	getDatabase,
	listDumps,
	provisionDatabase,
	restoreDatabase,
	secretsOf,
	type DatabaseRow
} from '#lib/server/databases.js';
import { containerAction, dockerStatus } from '#lib/server/docker.js';
import { parseForm } from '#lib/server/forms.js';
import { runningJob } from '#lib/server/jobs.js';
import { canRestore } from '#lib/databases.js';
import { localizeHref } from '#lib/paraglide/runtime.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'databases';
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** The database a form names; an unknown id sends the user back to the list. */
export function ownDatabase(id: string | undefined): DatabaseRow {
	const row = id ? getDatabase(id) : undefined;
	if (!row) redirect(303, localizeHref('/databases'));
	return row;
}

const fieldMessage: Record<string, () => string> = {
	name: m.db_error_name,
	engine: m.db_error_engine,
	image: m.docker_error_image,
	dbName: m.db_error_ident,
	dbUser: m.db_error_ident
};

const createForm = z
	.object({
		name: z.string(),
		engine: z.string(),
		image: z.string().default(''),
		dbName: z.string().default(''),
		dbUser: z.string().default(''),
		expose: z.enum(['true', 'false']).default('true')
	})
	.strict();

export async function createDatabaseAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, createForm);
	if (!parsed.data) return invalid('create', m.db_error_invalid());
	const result = databaseInput.safeParse({
		...parsed.data,
		expose: parsed.data.expose === 'true'
	});
	if (!result.success) {
		const fieldErrors: Record<string, string> = {};
		for (const issue of result.error.issues) {
			const key = String(issue.path[0] ?? '_form');
			fieldErrors[key] ??= fieldMessage[key]?.() ?? m.db_error_invalid();
		}
		return invalid('create', m.db_error_invalid(), fieldErrors);
	}
	if (!(await dockerStatus().catch(() => null))?.running)
		return invalid('create', m.db_error_no_docker());
	return guarded(event, AREA, 'create', result.data.name, () => {
		const row = createDatabase(result.data);
		const info = connectionInfo(row, secretsOf(row));
		let job;
		try {
			job = provisionDatabase(row);
		} catch (err) {
			deleteDatabaseRow(row.id);
			throw err;
		}
		return {
			id: row.id,
			jobId: job.id,
			// the one moment the password is shown without asking for it
			info
		};
	});
}

export async function controlAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: idSchema, action: z.enum(['start', 'stop', 'restart']) }).strict()
	);
	if (!parsed.data) return invalid('control', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const { action } = parsed.data;
	return guarded(event, AREA, action, row.id, async () => {
		await containerAction(row.containerName, action);
	}).then((o) => ({ ...o, kind: action }));
}

export async function dumpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('dump', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	// checked first: a refused start must not leave a "running" dump row behind
	if (runningJob(dumpJobKind(row.id))) return invalid('dump', m.db_error_dump_running());
	return startAudited(
		event,
		AREA,
		'dump',
		row.id,
		() => dumpDatabase(row),
		m.db_error_dump_running()
	);
}

const dumpRef = z.object({ id: idSchema, dumpId: z.coerce.number().int().positive() }).strict();

export async function restoreAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, dumpRef);
	if (!parsed.data) return invalid('restore', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const dump = listDumps(row.id, 200).find((d) => d.id === parsed.data.dumpId);
	if (!dump || dump.status !== 'ok') return invalid('restore', m.db_error_dump_missing());
	if (!canRestore(row.engine)) return invalid('restore', m.db_error_restore_engine());
	return startAudited(
		event,
		AREA,
		'restore',
		row.id,
		() => restoreDatabase(row, dump),
		m.db_error_restore_running(),
		{ dumpId: dump.id }
	);
}

export async function deleteDumpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, dumpRef);
	if (!parsed.data) return invalid('deleteDump', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const dump = listDumps(row.id, 200).find((d) => d.id === parsed.data.dumpId);
	if (!dump) return invalid('deleteDump', m.db_error_dump_missing());
	if (dump.status === 'running') return invalid('deleteDump', m.db_error_dump_running());
	return guarded(event, AREA, 'dump.delete', row.id, async () => {
		await deleteDump(dump);
	});
}

export async function deleteDatabaseAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('delete', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	return guarded(event, AREA, 'delete', row.id, async () => {
		for (const dump of listDumps(row.id, 10_000)) await deleteDump(dump);
		await destroyDatabase(row, { removeVolume: true });
		return { name: row.name };
	});
}
