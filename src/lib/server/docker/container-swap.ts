// Replaces a container by another one under the same name without a moment in which only the new one
// exists: the old one is renamed and stopped, and removed after the new one has started. When the new
// one cannot be created the old one gets its name back and runs again. Each replacement is written
// down first: after a stop of the panel exactly those are finished or undone, nothing found by name.
import { errMessage } from '#lib/shared/error-message.js';
import { setTimeout as sleep } from 'node:timers/promises';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import { log } from '#lib/server/log.js';
import { fire, notify, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';

type Agent = Pick<typeof agent, 'call'>;
type Existing = { name: string; state: string };

export type SwapEntry = SettingValue<'container_swaps'>[number];
export type Upgrade = NonNullable<SwapEntry['upgrade']>;

const swaps = (db: Db): SwapEntry[] => getSetting('container_swaps', db) ?? [];
async function writeSwaps(db: Db, list: SwapEntry[]): Promise<void> {
	if (list.length) setSetting('container_swaps', list, db);
	else deleteSetting('container_swaps', db);
	await onDisk(db);
}
/** An old container that could not be removed: the next start of the panel takes it away. */
async function leaveForLater(name: string, db: Db): Promise<void> {
	const left = getSetting('container_leftovers', db) ?? [];
	if (!left.includes(name)) setSetting('container_leftovers', [...left, name], db);
	await onDisk(db);
}

/** Replacements this process is in the middle of: their entries are not to be put right. */
const underWay = new Set<string>();
/** Told of already: the tries after the first say nothing new. */
const told = new Set<string>();
const tellOnce = (key: string, tell: () => void): void => {
	if (!told.has(key)) tell();
	told.add(key);
};
/** Entries that are being put right at this moment. */
const recovering = new Set<string>();
/** The replacement of `name` is over: done, undone, or (a version change) its row saved. */
export async function endSwap(name: string, db: Db = getDb()): Promise<void> {
	underWay.delete(name);
	for (const k of ['stuck', 'lost']) told.delete(`${k}:${name}`);
	await writeSwaps(
		db,
		swaps(db).filter((e) => e.name !== name)
	);
}
/**
 * Names a database has while its data moves to another version: the old data without a port, the new
 * one being filled. Both use volumes that belong to somebody else, so they go before anything starts.
 */
export const UPGRADE_FROM = '-atc-upgrade-from';
export const UPGRADE_TO = '-atc-upgrade-to';
const SLOW = { timeoutMs: 120_000 };

const WATCH_MS = 3000;

/**
 * A container starts for the engine before its program does: a wrong command or setting ends it a
 * moment later. One that ends with success has done its work.
 */
async function staysUp(a: Agent, name: string, emit: (line: string) => void): Promise<void> {
	for (const end = Date.now() + WATCH_MS; ;) {
		const c = await a.call('docker.container.inspect', { id: name }, { timeoutMs: 20_000 });
		const failed =
			c.state === 'restarting' ||
			((c.state === 'exited' || c.state === 'dead') && (c.exitCode ?? 0) !== 0);
		if (failed) {
			const { lines } = await a
				.call('docker.logs', { id: name, tail: 20 }, { timeoutMs: 20_000 })
				.catch(() => ({ lines: [] }));
			for (const l of lines) emit(l.line);
			throw new Error(m.docker_error_new_failed({ name, code: c.exitCode ?? 1 }));
		}
		if (c.state === 'exited' || Date.now() >= end) return;
		await sleep(500);
	}
}

export async function swapContainer(
	a: Agent,
	{ name, state }: Existing,
	create: () => Promise<{ id: string }>,
	emit: (line: string) => void,
	{ db = getDb(), upgrade }: { db?: Db; upgrade?: Upgrade } = {}
): Promise<{ id: string }> {
	// the cut replacement before this one is put right first
	if (recovering.has(name)) await tending;
	const aside = `${name}-atc-old-${Date.now()}`;
	const start = state === 'running' || state === 'restarting';
	underWay.add(name);
	try {
		// on the disk before anything changes: whoever comes after knows what to put right
		await writeSwaps(db, [
			...swaps(db).filter((e) => e.name !== name),
			{ name, aside, start, ...(upgrade ? { upgrade } : {}) }
		]);
	} catch (e) {
		underWay.delete(name);
		throw e;
	}
	try {
		await a.call('docker.container.rename', { id: name, name: aside }, SLOW);
	} catch (e) {
		await endSwap(name, db);
		throw e;
	}
	try {
		emit(`Stopping ${name}`);
		if (state === 'running' || state === 'restarting' || state === 'paused')
			await a.call('docker.container.action', { id: aside, action: 'stop', timeoutSec: 30 }, SLOW);
		emit(`Creating ${name}`);
		const made = await create();
		await staysUp(a, name, emit);
		emit(`Removing the previous ${name}`);
		// the new one runs: an old one that stays behind is only clutter, taken away at the next start
		await a
			.call('docker.container.action', { id: aside, action: 'remove', timeoutSec: 10 }, SLOW)
			.catch(async (err: unknown) => {
				log.warn({ err, name: aside }, 'old container not removed');
				await leaveForLater(aside, db);
			});
		// a version change ends its entry itself, once the database's row names the new volume
		if (!upgrade) await endSwap(name, db);
		return made;
	} catch (e) {
		emit(`Starting the previous ${name} again`);
		// a half-made new one has the name by now; none is there when its creation was refused
		await a
			.call('docker.container.action', { id: name, action: 'remove', timeoutSec: 10 }, SLOW)
			.catch(() => undefined);
		try {
			await putBack(a, { aside, name, start });
			await endSwap(name, db);
		} catch (err) {
			// an engine that stopped answering in the middle: before, the old one came back only with
			// the next start of the panel
			log.error({ err, name }, 'the previous container is not back yet');
			underWay.delete(name);
			tendLater(a, db);
		}
		throw e;
	}
}

async function putBack(
	a: Agent,
	{ aside, name, start }: { aside: string; name: string; start: boolean }
): Promise<void> {
	await a.call('docker.container.rename', { id: aside, name }, SLOW);
	if (start)
		await a.call('docker.container.action', { id: name, action: 'start', timeoutSec: 30 }, SLOW);
}

/** The container, or null when the engine has none of that name; other errors are thrown. */
const exists = (a: Agent, id: string) =>
	a
		.call('docker.container.inspect', { id }, { timeoutMs: 20_000 })
		.then((c) => c as { state: string; mounts?: { type: string; source: string }[] })
		.catch((e: unknown) => {
			// an engine that does not answer says nothing about the container: the entry stays
			if (e instanceof AgentError && e.code === 'not_found') return null;
			throw e;
		});
/** Takes a container away; true once it is gone. */
const removeQuiet = async (a: Agent, id: string, stop = false): Promise<boolean> => {
	// a clean end first: a database starts on the same files afterwards
	if (stop)
		await a
			.call('docker.container.action', { id, action: 'stop', timeoutSec: 60 }, SLOW)
			.catch(() => undefined);
	return a.call('docker.container.action', { id, action: 'remove', timeoutSec: 10 }, SLOW).then(
		() => true,
		async () => (await exists(a, id)) === null
	);
};

type Recovery = {
	db?: Db;
	finishUpgrade?: (upgrade: Upgrade) => void | Promise<void>;
	/** Whether the database in this container answers; waits a while for it. */
	answers?: (name: string) => Promise<boolean>;
	/** Makes the database's container again on the volume its record names (the old one). */
	rebuild?: (upgrade: Upgrade) => Promise<void>;
};

/**
 * Old containers a replacement could not remove: taken away at the panel's start and in the nightly
 * maintenance (a server may run for months without a restart). How many are still there.
 */
export async function removeLeftovers(a: Agent = agent, db: Db = getDb()): Promise<number> {
	const left = getSetting('container_leftovers', db) ?? [];
	if (!left.length) return 0;
	const removed = new Set<string>();
	for (const name of left) if (await removeQuiet(a, name, true)) removed.add(name);
	// read again: one added while the engine was busy stays on the list (no await between the read
	// and the write, so nothing comes between them)
	const still = (getSetting('container_leftovers', db) ?? []).filter((n) => !removed.has(n));
	if (still.length) setSetting('container_leftovers', still, db);
	else deleteSetting('container_leftovers', db);
	await onDisk(db);
	return still.length;
}

type Ctx = Required<Pick<Recovery, 'db'>> & Omit<Recovery, 'db'>;
type Found = Awaited<ReturnType<typeof exists>>;
type Copies = OpResult<'docker.containers'>['containers'];

/**
 * Takes the two copies a version change made of the database away; false when one is still there.
 * Both use volumes of the database: while one of them runs, the old container does not start on the
 * same files.
 */
async function copiesGone(a: Agent, e: SwapEntry, all: Copies, db: Db): Promise<boolean> {
	const stuck: string[] = [];
	for (const c of all)
		if (
			[UPGRADE_FROM, UPGRADE_TO].some((end) => c.name.startsWith(`${e.name}${end}`)) &&
			!(await removeQuiet(a, c.name, true))
		)
			stuck.push(c.name);
	if (!stuck.length) return true;
	tellOnce(`stuck:${e.name}`, () =>
		notify(
			'docker.swap',
			{
				key: e.name,
				severity: 'critical',
				title: say('docker_swap_stuck', { name: e.name }),
				body: say('docker_swap_stuck_body', { names: stuck.join(', ') }),
				data: { name: e.name, stuck }
			},
			{ db }
		)
	);
	return false;
}

/**
 * The old container is gone too: its data is still in the old volume, and the database is made
 * again on it. Until that works nothing of the new one goes; false: it did not.
 */
async function madeAgain(e: SwapEntry, u: Upgrade, { db, rebuild }: Ctx): Promise<boolean> {
	// the rebuild replaces the container by the same road
	recovering.delete(e.name);
	const error = rebuild
		? await rebuild(u).then(
				() => null,
				(err: unknown) => errMessage(err)
			)
		: 'no way to make it again';
	if (error === null) return true;
	log.warn({ err: error, name: e.name }, 'database container not made again');
	tellOnce(`lost:${e.name}`, () =>
		notify(
			'docker.swap',
			{
				key: e.name,
				severity: 'critical',
				title: say('docker_swap_lost', { name: e.name }),
				body: say('docker_swap_lost_body', { volume: u.oldVolume, error }),
				data: { name: e.name, volume: u.oldVolume }
			},
			{ db }
		)
	);
	return false;
}

/** A version change that was cut: to the new version when it answers, else back. Whether it ended. */
async function recoverUpgrade(
	a: Agent,
	e: SwapEntry,
	u: Upgrade,
	{ now, all }: { now: Found; all: Copies },
	ctx: Ctx
): Promise<boolean> {
	const { db, finishUpgrade, answers } = ctx;
	if (!(await copiesGone(a, e, all, db))) return false;
	const onNew =
		now?.state === 'running' &&
		(now.mounts ?? []).some((x) => x.type === 'volume' && x.source === u.volume);
	const aside = await exists(a, e.aside);
	// running is not enough: the load may have stopped short of a database that answers; with
	// the old one gone there is nothing else to go back to
	if (onNew && (!aside || !answers || (await answers(e.name)))) {
		await finishUpgrade?.(u);
		if (aside && !(await removeQuiet(a, e.aside))) await leaveForLater(e.aside, db);
		return true;
	}
	if (now && !(await removeQuiet(a, e.name, true))) return false;
	if (aside) {
		await putBack(a, { aside: e.aside, name: e.name, start: e.start });
		if (onNew)
			notify(
				'docker.swap',
				{
					key: e.name,
					severity: 'warning',
					title: say('docker_swap_unhealthy', { name: e.name }),
					body: say('docker_swap_unhealthy_body'),
					data: { name: e.name }
				},
				{ db }
			);
	} else if (!(await madeAgain(e, u, ctx))) return false;
	await a
		.call('docker.volume.remove', { name: u.volume }, { timeoutMs: 60_000 })
		.catch(() => undefined);
	return true;
}

/** Any other replacement that was cut. Whether it ended. */
async function recoverSwap(a: Agent, e: SwapEntry, now: Found, db: Db): Promise<boolean> {
	if (!(await exists(a, e.aside))) return true;
	// the new one runs: only the old one is left to go; otherwise the old one comes back
	if (now?.state === 'running') {
		if (!(await removeQuiet(a, e.aside, true))) await leaveForLater(e.aside, db);
		return true;
	}
	if (now && !(await removeQuiet(a, e.name))) return false;
	await putBack(a, { aside: e.aside, name: e.name, start: e.start });
	return true;
}

/**
 * Panel start: each replacement written down and not ended is finished when its new container runs
 * (a version change: on the new volume and answering, and `finishUpgrade` saves the row), otherwise
 * undone. Other containers, whatever their names, are left alone. An entry whose containers cannot
 * be taken away stays for the next try (`tendSwaps`); one the engine does not answer for, too.
 */
export async function recoverSwaps(
	a: Agent = agent,
	{ db = getDb(), ...ways }: Recovery = {}
): Promise<number> {
	await removeLeftovers(a, db);
	const list = swaps(db).filter((e) => !underWay.has(e.name));
	if (!list.length) return 0;
	const all = (await a.call('docker.containers', { all: true, managed: false }, SLOW)).containers;
	// a version change first: the copies it made of the database go before it starts again
	const ordered = [...list.filter((e) => e.upgrade), ...list.filter((e) => !e.upgrade)];
	const failed: unknown[] = [];
	for (const e of ordered) {
		recovering.add(e.name);
		try {
			const now = await exists(a, e.name);
			const ended = e.upgrade
				? await recoverUpgrade(a, e, e.upgrade, { now, all }, { db, ...ways })
				: await recoverSwap(a, e, now, db);
			if (ended) await endSwap(e.name, db);
		} catch (err) {
			// the others are put right all the same
			log.warn({ err, name: e.name }, 'container replacement not put right');
			failed.push(err);
		} finally {
			recovering.delete(e.name);
		}
	}
	if (failed.length) throw failed[0];
	return ordered.length;
}

/** Waits before the next try; the last one goes on. */
const TEND_WAITS_MS = [1, 2, 5, 15, 30].map((min) => min * 60_000);
let ways: Recovery = {};
let tries = 0;
let next: NodeJS.Timeout | null = null;
let tending: Promise<void> = Promise.resolve();
function tendLater(a: Agent, db: Db): void {
	if (next) return;
	const wait = TEND_WAITS_MS[Math.min(tries, TEND_WAITS_MS.length - 1)];
	next = setTimeout(() => {
		next = null;
		tries++;
		void tendSwaps(undefined, a, db);
	}, wait).unref();
}
const alertKey = (name: string) => `waiting:${name}`;

/**
 * Puts cut replacements right, again and again until none is left: at the panel's start, and when
 * one could not be taken back while the panel runs. A container that is still missing at the second
 * try is told of, and so is its return.
 */
export function tendSwaps(
	given?: Recovery,
	a: Agent = agent,
	db: Db = given?.db ?? getDb()
): Promise<void> {
	if (given) ways = given;
	tending = tending.then(async () => {
		const before = swaps(db).map((e) => e.name);
		const error = await recoverSwaps(a, { ...ways, db }).then(
			() => null,
			(err: unknown) => err
		);
		const left = swaps(db).filter((e) => !underWay.has(e.name));
		for (const name of before)
			if (!left.some((e) => e.name === name))
				resolve(
					'docker.swap',
					alertKey(name),
					{ title: say('docker_swap_ended', { name }) },
					{ db }
				);
		if (left.length) {
			log.warn({ err: error, names: left.map((e) => e.name) }, 'docker: replacements still open');
			if (tries > 0)
				for (const { name } of left)
					fire(
						'docker.swap',
						alertKey(name),
						{
							severity: 'critical',
							title: say('docker_swap_waiting', { name }),
							body: say('docker_swap_waiting_body', { error: error ? errMessage(error) : '-' }),
							data: { name }
						},
						{ db }
					);
			tendLater(a, db);
			return;
		}
		if (error) log.warn({ err: error }, 'docker: old containers not looked at');
		tries = 0;
	});
	tending = tending.catch((err: unknown) =>
		log.warn({ err }, 'docker: interrupted container replacements not checked')
	);
	return tending;
}
