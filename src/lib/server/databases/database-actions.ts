import { goneTo } from '#lib/server/platform/gone.js';
import { recordedPorts } from '#lib/server/databases/rows.js';
// Form-action bodies of /databases and /databases/[id]: parse, run through the databases service,
// audit. Pages re-export the ones they need.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireSudo } from '#lib/server/auth/guard.js';
import {
	guarded,
	invalid,
	type Outcome,
	type Refused,
	startAudited
} from '#lib/server/platform/action-kit.js';
import {
	applyPatch,
	rotatePassword,
	settleOnceUp,
	settlePending,
	updateDatabase
} from '#lib/server/databases/changes.js';
import { connectionInfo } from '#lib/server/databases/connection.js';
import {
	createDatabase,
	databaseInput,
	deleteDatabaseRow,
	busyDbPorts,
	getDatabase,
	typedName,
	renameDatabase,
	secretsOf
} from '#lib/server/databases/rows.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { deleteDump, dumpDatabase, getDump } from '#lib/server/databases/dumps.js';
import {
	destroyDatabase,
	processorMissing,
	provisionDatabase,
	rebuildDatabase,
	upgradeDatabase
} from '#lib/server/databases/containers.js';
import {
	withDatabase,
	dumpJobKind,
	passwordJobKind,
	updateJobKind
} from '#lib/server/databases/holds.js';
import { restoreDatabase, restoreToNewDatabase } from '#lib/server/databases/load.js';
import { testConnection } from '#lib/server/databases/connection.js';
import { changeVersion } from '#lib/server/databases/database-upgrade.js';
import { forgetStarted } from '#lib/server/databases/started-for-dump.js';
import { agent } from '#lib/server/agent/client.js';
import { containerNamed } from '#lib/server/databases/containers.js';
import { containerAction } from '#lib/server/docker/docker.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { ENGINES, IMAGE_TAG, imageVersion, nameProblem } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';

export const AREA = 'databases';
export const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** Another server runs it now: nothing that would start the one here. */
export const movedAway = (kind: string, row: DatabaseRow): Refused | null =>
	row.movedTo ? invalid(kind, m.db_moved_desc({ server: row.movedTo })) : null;

/** The database a form names; an unknown id sends the user back to the list. */
export function ownDatabase(id: string | undefined): DatabaseRow {
	const row = id ? getDatabase(id) : undefined;
	if (!row) goneTo('/databases');
	return row;
}

/**
 * The same for work that signs in: a change that was cut is settled first, or it would sign in with
 * the names or the password of before.
 */
async function settledDatabase(id: string): Promise<DatabaseRow> {
	const row = ownDatabase(id);
	return row.pending
		? withDatabase(id, () => settlePending(row)).catch(() => ownDatabase(id))
		: row;
}

const fieldMessage: Record<string, () => string> = {
	name: m.db_error_name,
	engine: m.db_error_engine,
	version: m.db_error_version,
	dbName: m.db_error_ident,
	dbUser: m.db_error_ident,
	memoryMb: m.db_error_invalid
};

/** What `nameProblem` says. */
const nameMessage = {
	form: m.db_error_ident,
	long: m.db_error_ident_long,
	reserved: m.db_error_ident_reserved
};

const createForm = z
	.object({
		name: z.string(),
		engine: z.string(),
		version: z.string().default(''),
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
			fieldErrors[key] ??=
				(issue.message in nameMessage
					? nameMessage[issue.message as keyof typeof nameMessage]()
					: undefined) ??
				fieldMessage[key]?.() ??
				m.db_error_invalid();
		}
		return invalid('create', m.db_error_invalid(), fieldErrors);
	}
	const noDocker = await needsDocker('create');
	if (noDocker) return noDocker;
	const missing = await processorMissing(result.data.engine);
	if (missing) return invalid('create', m.db_error_invalid(), { engine: missing });
	const busy = result.data.expose ? await busyDbPorts(recordedPorts()) : [];
	return guarded(event, AREA, 'create', result.data.name, () => {
		const row = createDatabase(result.data, undefined, busy);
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
	const away = action === 'stop' ? null : movedAway('control', row);
	if (away) return away;
	if (row.guard && action === 'stop') return invalid('control', m.db_guard_no_stop());
	// stopped, it waits for the word of another server, which may be running it by now
	if (
		row.guard &&
		(action === 'start' || (await containerNamed(agent, row.containerName))?.state !== 'running')
	)
		return invalid('control', m.db_guard_no_start());
	// not under a restore, an update or a new password: they stop and start the container themselves
	return guarded(event, AREA, action, row.id, () =>
		withDatabase(row.id, async () => {
			await containerAction(row.containerName, action);
			// what its owner did with it is no longer the backup's to undo
			forgetStarted(row.containerName);
		})
	).then((o) => {
		if (o.ok && action !== 'stop') void settleOnceUp(row.id);
		return { ...o, kind: action };
	});
}

export async function upgradeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('upgrade', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const away = movedAway('upgrade', row);
	if (away) return away;
	if (runningJob(dumpJobKind(row.id))) return invalid('upgrade', m.db_error_dump_running());
	return startAudited(
		event,
		AREA,
		'upgrade',
		row.id,
		() => upgradeDatabase(row),
		m.db_error_update_running(),
		{ image: row.image }
	);
}

/** Makes a lost container again on the volume that still has the data. */
export async function rebuildAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('rebuild', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const away = movedAway('rebuild', row);
	if (away) return away;
	return startAudited(
		event,
		AREA,
		'rebuild',
		row.id,
		() => rebuildDatabase(row),
		m.db_error_update_running()
	);
}

const versionField = z.string().trim().regex(IMAGE_TAG);

/** Moves the data to another version of the engine; name, port and password stay. */
export async function versionAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: idSchema, version: versionField }).strict()
	);
	if (!parsed.data)
		return invalid('version', m.db_error_invalid(), { version: m.db_error_version() });
	const row = ownDatabase(parsed.data.id);
	const away = movedAway('version', row);
	if (away) return away;
	const { version } = parsed.data;
	const from = imageVersion(row.image);
	if (version === from)
		return invalid('version', m.db_error_invalid(), { version: m.db_error_version_same() });
	if (runningJob(dumpJobKind(row.id))) return invalid('version', m.db_error_dump_running());
	return startAudited(
		event,
		AREA,
		'version',
		row.id,
		() => changeVersion(row, version),
		m.db_error_update_running(),
		{ from, to: version }
	);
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
	const parsed = await parseForm(
		event.request,
		dumpRef.extend({ unsaved: z.enum(['', 'yes']).default('') })
	);
	if (!parsed.data) return invalid('restore', m.db_error_invalid());
	const safety = parsed.data.unsaved !== 'yes';
	const row = ownDatabase(parsed.data.id);
	const away = movedAway('restore', row);
	if (away) return away;
	const dump = getDump(row.id, parsed.data.dumpId);
	if (!dump || dump.status !== 'ok') return invalid('restore', m.db_error_dump_missing());
	return startAudited(
		event,
		AREA,
		'restore',
		row.id,
		() => restoreDatabase(row, dump, { safety }),
		m.db_error_restore_running(),
		{ dumpId: dump.id, safety }
	);
}

const copyForm = dumpRef.extend({ name: databaseInput.shape.name, version: versionField });

/** Restores a dump into a new database; the one it was taken from keeps running as it is. */
export async function restoreNewAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, copyForm);
	if (!parsed.data)
		return invalid('restoreNew', m.db_error_invalid(), {
			...(parsed.fieldErrors.name ? { name: m.db_error_name() } : {}),
			...(parsed.fieldErrors.version ? { version: m.db_error_version() } : {})
		});
	const row = ownDatabase(parsed.data.id);
	const dump = getDump(row.id, parsed.data.dumpId);
	if (!dump || dump.status !== 'ok') return invalid('restoreNew', m.db_error_dump_missing());
	const noDocker = await needsDocker('restoreNew');
	if (noDocker) return noDocker;
	const { name, version } = parsed.data;
	return guarded(
		event,
		AREA,
		'restore.new',
		row.id,
		() => {
			const { row: made, job } = restoreToNewDatabase(row, dump, name, { version });
			return { jobId: job.id, id: made.id };
		},
		{ dumpId: dump.id, name, version }
	);
}

export async function deleteDumpAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, dumpRef);
	if (!parsed.data) return invalid('deleteDump', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const dump = getDump(row.id, parsed.data.dumpId);
	if (!dump) return invalid('deleteDump', m.db_error_dump_missing());
	if (dump.status === 'running') return invalid('deleteDump', m.db_error_dump_running());
	return guarded(event, AREA, 'dump.delete', row.id, async () => {
		await deleteDump(dump);
	});
}

export async function deleteDatabaseAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: idSchema, forget: z.literal('1').optional() }).strict()
	);
	if (!parsed.data) return invalid('delete', m.db_error_invalid());
	const forget = parsed.data.forget === '1';
	const row = ownDatabase(parsed.data.id);
	// a job under way would go on after it and leave a container the panel no longer knows
	return guarded(event, AREA, 'delete', row.id, () =>
		withDatabase(row.id, async () => {
			await destroyDatabase(row, { removeVolume: true, forget, dumps: true });
			return { name: row.name };
		})
	);
}

/** No server the panel runs on has more: a typing mistake is caught, not a real size. */
const DB_MEMORY_MAX_MB = 4 * 1024 * 1024;
const updateForm = z
	.object({
		id: idSchema,
		name: z.string().trim().min(1).max(80),
		dbName: typedName,
		dbUser: typedName,
		expose: z.enum(['true', 'false']).default('true'),
		// empty: no limit
		memoryMb: z
			.union([
				z.literal('').transform(() => null),
				z.coerce.number().int().min(1).max(DB_MEMORY_MAX_MB)
			])
			// not sent: the limit it has stays
			.optional(),
		// MongoDB only; not sent: it stays as it is
		replicaSet: z.enum(['true', 'false']).optional()
	})
	.strict();

/** Settings of an existing database; identifier and port changes rebuild the container as a job. */
export async function updateDatabaseAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, updateForm);
	if (!parsed.data) {
		const fe: Record<string, string> = {};
		for (const k of Object.keys(parsed.fieldErrors))
			fe[k] = fieldMessage[k]?.() ?? m.db_error_invalid();
		return invalid('update', m.db_error_invalid(), fe);
	}
	const f = parsed.data;
	const row = await settledDatabase(f.id);
	const away = movedAway('update', row);
	if (away) return away;
	const { hasUsers, renamesDatabase, minMemoryMb, label } = ENGINES[row.engine];
	if (f.memoryMb && f.memoryMb < minMemoryMb && f.memoryMb !== row.memoryMb)
		return invalid('update', m.db_error_invalid(), {
			memoryMb: m.db_error_memory({ min: minMemoryMb })
		});
	if (hasUsers && !renamesDatabase && f.dbName !== undefined && f.dbName !== row.dbName)
		return invalid('update', m.db_error_invalid(), {
			dbName: m.db_error_dbname_fixed({ engine: label })
		});
	// a name it has already stays usable, whatever is asked of a new one
	for (const key of ['dbName', 'dbUser'] as const) {
		const name = f[key];
		const problem = hasUsers && name && name !== row[key] && nameProblem(row.engine, key, name);
		if (problem) return invalid('update', m.db_error_invalid(), { [key]: nameMessage[problem]() });
	}
	const patch = {
		name: f.name,
		dbName: hasUsers ? f.dbName : undefined,
		dbUser: hasUsers ? f.dbUser : undefined,
		expose: f.expose === 'true',
		memoryMb: f.memoryMb,
		replicaSet: row.engine === 'mongodb' && f.replicaSet ? f.replicaSet === 'true' : undefined
	};
	const recorded = recordedPorts();
	// only a database that is about to get a port needs to know which ones are somebody else's
	const busy = patch.expose && row.port === null ? await busyDbPorts(recorded) : [];
	const ports = [...recorded, ...busy];
	const { rebuild } = applyPatch(row, patch, ports);
	if (!rebuild) {
		if (f.name === row.name) return { kind: 'update', ok: true, unchanged: true };
		return guarded(event, AREA, 'update', row.id, () => {
			renameDatabase(row, f.name);
			return { name: f.name };
		});
	}
	if (runningJob(updateJobKind(row.id))) return invalid('update', m.db_error_update_running());
	return startAudited(
		event,
		AREA,
		'update',
		row.id,
		() => updateDatabase(row, patch, { busy }),
		m.db_error_update_running(),
		{
			name: f.name,
			dbName: patch.dbName ?? null,
			dbUser: patch.dbUser ?? null,
			expose: patch.expose,
			memoryMb: patch.memoryMb,
			...(patch.replicaSet === undefined ? {} : { replicaSet: patch.replicaSet })
		}
	);
}

/** A new random password; redis/valkey recreate the container, the others run SQL. */
export async function passwordAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('password', m.db_error_invalid());
	const row = await settledDatabase(parsed.data.id);
	if (runningJob(updateJobKind(row.id)) || runningJob(passwordJobKind(row.id)))
		return invalid('password', m.db_error_update_running());
	return startAudited(
		event,
		AREA,
		'password',
		row.id,
		() => rotatePassword(row),
		m.db_error_update_running()
	);
}

/** "Test the connection": the login an app makes, and the loopback port host apps use. */
export async function testConnectionAction(event: RequestEvent): Promise<Outcome> {
	const parsed = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!parsed.data) return invalid('test', m.db_error_invalid());
	const row = ownDatabase(parsed.data.id);
	const t = await testConnection(row);
	if (!t.login)
		return invalid('test', m.db_test_login_failed({ detail: t.detail ?? m.db_test_no_detail() }));
	if (t.hostPort === false)
		return invalid('test', m.db_test_port_closed({ port: String(row.port ?? '') }));
	return { kind: 'test', ok: true, hostPort: t.hostPort };
}
