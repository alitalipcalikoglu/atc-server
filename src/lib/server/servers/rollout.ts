// Updates the panels of several servers, one after the other: the first alone, the next ones side
// by side as many as were asked for. The first that does not come back well ends it, and the rest
// stays on the version it has. What was begun on a server goes on there whatever becomes of this job.
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import * as m from '#lib/paraglide/messages.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { publishScopes } from '#lib/server/platform/live.js';
import { errText } from '#lib/server/platform/error-text.js';
import { askServer, callServer, Declined, ServerProblem, type Answer } from './ask.js';
import { updateOut, type UpdateAnswer } from './figures.js';
import { callText } from './parts.js';
import { checkServer, getServer, keyOf, type ServerRow } from './servers.js';

/** How long is waited between two looks, for its turn and its end, for an answer, and afterwards. */
export const pace = {
	everyMs: 5000,
	/** The update itself, and the work on that server it lets finish before. */
	endMs: 3 * 3600_000,
	/** The panel restarts in between; it is not gone for longer than this. */
	silentMs: 10 * 60_000,
	/** An update that was taken and never begins. */
	idleMs: 2 * 60_000,
	/** The new version runs for so long before the next server is begun. */
	settleMs: 60_000
};

const started = z.object({ ok: z.literal(true) });
const look = (row: ServerRow, signal?: AbortSignal): Promise<UpdateAnswer> =>
	callServer(row.url, keyOf(row), '/server/update', updateOut, { signal });
const ask = async (row: ServerRow): Promise<Answer> => {
	const answer = await askServer(row.url, keyOf(row));
	if (row.machine && answer.figures.id !== row.machine)
		throw new Error(m.servers_error_other_machine());
	return answer;
};
const critical = (a: Answer): Set<string> =>
	new Set(a.alerts.filter((x) => x.severity === 'critical').map((x) => x.title));

type Said = (line: string) => void;

/** Waits for the end of an update that was taken there; throws unless the new version runs. */
async function untilDone(
	row: ServerRow,
	before: string | null,
	version: string,
	say: Said,
	signal: AbortSignal
): Promise<void> {
	const begun = Date.now();
	let heard = begun;
	let busy = begun;
	let phase = '';
	for (;;) {
		await sleep(pace.everyMs, undefined, { signal });
		const now = Date.now();
		if (now - begun > pace.endMs) throw new Error(m.servers_update_endless());
		const at = await look(row, signal).catch((e: unknown) => {
			signal.throwIfAborted();
			// a panel that restarts answers nothing, or its web server answers in its place
			if (e instanceof ServerProblem || (e instanceof Declined && e.status >= 500)) return null;
			throw e;
		});
		if (!at) {
			if (now - heard > pace.silentMs) throw new Error(m.servers_update_silent());
			continue;
		}
		heard = now;
		const own = at.last && at.last.id !== before ? at.last : null;
		const next = at.waiting ? 'waiting' : own?.status === 'running' ? 'running' : '';
		if (next) busy = now;
		if (next && next !== phase)
			say(next === 'waiting' ? m.servers_update_waiting() : m.servers_update_running());
		phase = next;
		if (next) continue;
		if (own?.status === 'failed' || own?.status === 'rolled_back')
			throw new Error(m.servers_update_failed({ reason: own.error ?? own.status }));
		// (the record of the run is gone when the server itself started again meanwhile)
		if (at.version === version && own?.status !== 'unknown') return;
		if (now - busy <= pace.idleMs) continue;
		if (at.version === version) return;
		throw new Error(m.servers_update_idle());
	}
}

/**
 * Updates one server and looks whether it is well afterwards. `updated`: false when it had the
 * version already.
 */
async function updateOne(
	row: ServerRow,
	wanted: string | null,
	say: Said,
	signal: AbortSignal
): Promise<{ version: string; updated: boolean }> {
	const first = await ask(row);
	const was = await look(row, signal);
	if (wanted && was.version === wanted) {
		say(m.servers_update_current({ version: wanted }));
		return { version: wanted, updated: false };
	}
	try {
		await callServer(row.url, keyOf(row), '/server/update', started, {
			body: wanted ? { version: wanted } : {},
			timeoutMs: 90_000,
			signal
		});
	} catch (e) {
		if (!(e instanceof Declined) || e.status !== 409) throw e;
		if (e.said === 'other_version') throw new Error(m.servers_update_other_version(), { cause: e });
		if (e.said !== 'up_to_date') throw e;
		if (wanted) throw new Error(m.servers_update_other_version(), { cause: e });
		say(m.servers_update_current({ version: was.version }));
		return { version: was.version, updated: false };
	}
	// what it found newest is known only now: the question before this one may have been a day old
	const target = wanted ?? (await look(row, signal).catch(() => was)).available ?? was.available;
	if (!target) throw new Error(m.servers_update_idle());
	say(m.servers_update_begun({ from: was.version, to: target }));
	await untilDone(row, was.last?.id ?? null, target, say, signal);
	say(m.servers_update_settling({ version: target }));
	await sleep(pace.settleMs, undefined, { signal });
	const after = await ask(row);
	if (after.figures.version !== target)
		throw new Error(m.servers_update_went_back({ version: after.figures.version }));
	const known = critical(first);
	const fresh = [...critical(after)].filter((title) => !known.has(title));
	if (fresh.length) throw new Error(m.servers_update_alert({ alert: fresh.join('; ') }));
	return { version: target, updated: true };
}

/** `ids` in the order they are to be updated in. */
export function updateServers(ids: readonly string[], atOnce: number, db: Db = getDb()): Job {
	return startJob(
		'servers.update',
		async (emit, signal) => {
			const left = [...ids];
			const done: string[] = [];
			const failed: string[] = [];
			let version: string | null = null;
			/** One of them was updated and is well: the next ones may go side by side. */
			let tried = false;
			const one = async (id: string): Promise<void> => {
				const row = getServer(id, db);
				if (!row) return;
				const say = (line: string) => emit(`${row.name}: ${line}`);
				try {
					const end = await updateOne(row, version, say, signal);
					version = end.version;
					tried ||= end.updated;
					done.push(row.name);
					if (end.updated) say(m.servers_update_well({ version }));
				} catch (e) {
					const why = signal.aborted ? m.servers_update_left() : (callText(e) ?? errText(e));
					failed.push(`${row.name}: ${why}`);
					say(why);
				}
				await checkServer(row, { db }).catch(() => undefined);
				publishScopes(['servers']);
			};
			while (left.length && !failed.length && !signal.aborted)
				await Promise.all(left.splice(0, tried ? atOnce : 1).map(one));
			const rest = left.flatMap((id) => getServer(id, db)?.name ?? []);
			if (done.length) emit(m.servers_update_sum_done({ names: done.join(', ') }));
			if (rest.length) emit(m.servers_update_sum_rest({ names: rest.join(', ') }));
			signal.throwIfAborted();
			if (failed.length) throw new Error(failed.join('\n'));
			return { version };
		},
		{ exclusive: true, cancellable: true }
	);
}
