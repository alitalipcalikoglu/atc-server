// Form-action bodies of the copies of other servers' databases, and of the two ways a database here
// gets free of one: it runs here again, or is not guarded any more.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import type { StandbyView } from '#lib/databases.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { AREA, idSchema, ownDatabase } from '#lib/server/databases/database-actions.js';
import { databaseInput } from '#lib/server/databases/rows.js';
import { needsDocker } from '#lib/server/docker/needs-docker.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { errText } from '#lib/server/platform/error-text.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { runningJob } from '#lib/server/platform/jobs.js';
import { getServer, listServers } from '#lib/server/servers/servers.js';
import { runHere } from './guard.js';
import { offeredBy } from './link.js';
import {
	addStandby,
	copyStandby,
	getStandby,
	listStandbys,
	serverNameOf,
	standbyJobKind,
	type StandbyRow
} from './standby.js';
import { getDb } from '#lib/server/db/index.js';
import { autoOff, autoOn } from './auto.js';
import { removeStandby, takeOver } from './takeover.js';

export const standbyViews = (): StandbyView[] =>
	listStandbys().map((s) => ({
		id: s.id,
		name: s.name,
		server: serverNameOf(s, getDb()),
		image: s.image,
		state: s.state,
		jobId: runningJob(standbyJobKind(s.id))?.id ?? null,
		syncedAt: s.syncedAt,
		error: s.error,
		witness: s.witnessId ? (getServer(s.witnessId)?.name ?? '') : null,
		guarded: s.tokenEnc !== null
	}));

/** The servers of the list, for the two windows that choose one. */
export const serverOptions = (): { value: string; label: string }[] =>
	listServers().map((s) => ({ value: s.id, label: s.name }));

const serverId = z.string().uuid();
const standbyId = z.string().regex(/^[0-9a-f]{10}$/);

export async function standbyAddAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'standbyAdd';
	const { data } = await parseForm(
		event.request,
		z.object({ server: serverId, database: z.string().min(1).max(100) }).strict()
	);
	if (!data) return invalid(kind, m.db_error_invalid(), { database: m.standby_error_choose() });
	const server = getServer(data.server);
	if (!server) return invalid(kind, m.servers_error_gone());
	const noDocker = await needsDocker(kind);
	if (noDocker) return noDocker;
	if (listStandbys().some((s) => s.serverId === server.id && s.remoteId === data.database))
		return invalid(kind, m.db_error_invalid(), { database: m.standby_error_twice() });
	let name: string;
	try {
		const there = (await offeredBy(server)).find((d) => d.id === data.database);
		if (!there?.ready)
			return invalid(kind, m.db_error_invalid(), { database: m.standby_error_no_log() });
		name = there.name;
	} catch (e) {
		return invalid(kind, errText(e));
	}
	return guarded(event, AREA, 'standby.add', `${server.name}/${name}`, () => {
		const row = addStandby({ serverId: server.id, remoteId: data.database, name });
		return { jobId: copyStandby(row).id };
	}).then((o) => ({ ...o, kind }));
}

/** The copy a form names. */
async function ofForm<T extends z.ZodRawShape>(
	event: RequestEvent,
	more: T
): Promise<{ row: StandbyRow; data: z.infer<z.ZodObject<T>> } | string> {
	const { data } = await parseForm(event.request, z.object({ id: standbyId, ...more }).strict());
	if (!data) return m.db_error_invalid();
	const row = getStandby((data as unknown as { id: string }).id);
	return row ? { row, data: data as unknown as z.infer<z.ZodObject<T>> } : m.standby_error_gone();
}

export async function standbyCopyAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const it = await ofForm(event, {});
	if (typeof it === 'string') return invalid('standbyCopy', it);
	const { row } = it;
	if (!['copying', 'following', 'broken'].includes(row.state))
		return invalid('standbyCopy', m.standby_error_state());
	return startAudited(
		event,
		AREA,
		'standby.copy',
		row.name,
		() => copyStandby(row),
		m.db_error_busy()
	);
}

export async function standbyTakeAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'standbyTake';
	const it = await ofForm(event, {
		name: z.string().max(200),
		/** The other server is down for certain: it is not asked to stop first. */
		down: z.literal('1').optional()
	});
	if (typeof it === 'string') return invalid(kind, it);
	const { row, data } = it;
	const name = databaseInput.shape.name.safeParse(data.name);
	if (!name.success) return invalid(kind, m.db_error_invalid(), { name: m.db_error_name() });
	if (row.state !== 'following' && row.state !== 'taking')
		return invalid(kind, m.standby_error_state());
	const how = data.down ? 'down' : 'asked';
	return startAudited(
		event,
		AREA,
		'standby.take',
		row.name,
		() => takeOver(row, { name: name.data, how }),
		m.db_error_busy(),
		{ how }
	);
}

/** Turns the taking by itself on, with the server that agrees to it, or off. */
export async function standbyAutoAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'standbyAuto';
	const it = await ofForm(event, { witness: serverId.or(z.literal('')).default('') });
	if (typeof it === 'string') return invalid(kind, it);
	const { row, data } = it;
	const witness = data.witness;
	if (!witness)
		return guarded(event, AREA, 'standby.manual', row.name, () => autoOff(row)).then((o) => ({
			...o,
			kind
		}));
	if (row.state !== 'following' || row.tokenEnc) return invalid(kind, m.standby_error_state());
	const third = getServer(witness);
	const main = getServer(row.serverId);
	if (!third || third.id === row.serverId || third.machine === main?.machine)
		return invalid(kind, m.db_error_invalid(), { witness: m.standby_error_witness() });
	return startAudited(
		event,
		AREA,
		'standby.auto',
		row.name,
		() => autoOn(row, third.id),
		m.db_error_busy(),
		{ witness: third.name }
	);
}

export async function standbyRemoveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const kind = 'standbyRemove';
	const it = await ofForm(event, { forget: z.literal('1').optional() });
	if (typeof it === 'string') return invalid(kind, it);
	return guarded(event, AREA, 'standby.remove', it.row.name, () =>
		removeStandby(it.row, { forget: it.data.forget === '1' })
	).then((o) => ({ ...o, kind }));
}

/** The database runs here (again), and no other server takes its place by itself. */
export async function runHereAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const { data } = await parseForm(event.request, z.object({ id: idSchema }).strict());
	if (!data) return invalid('runHere', m.db_error_invalid());
	const row = ownDatabase(data.id);
	return startAudited(
		event,
		AREA,
		'run.here',
		row.id,
		() => runHere(row),
		m.db_error_update_running(),
		{ moved: row.movedTo }
	);
}
