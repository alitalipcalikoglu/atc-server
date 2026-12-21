// Replaces a container by another one under the same name without a moment in which only the new one
// exists: the old one is renamed and stopped, and removed after the new one has started. When the new
// one cannot be created the old one gets its name back and runs again. Each replacement is written
// down first: after a stop of the panel exactly those are finished or undone, nothing found by name.
import { setTimeout as sleep } from 'node:timers/promises';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { onDisk } from '#lib/server/db/durable.js';
import { log } from '#lib/server/log.js';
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
/** The replacement of `name` is over: done, undone, or (a version change) its row saved. */
export async function endSwap(name: string, db: Db = getDb()): Promise<void> {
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
	const aside = `${name}-atc-old-${Date.now()}`;
	const start = state === 'running' || state === 'restarting';
	// on the disk before anything changes: the next start of the panel knows what to put right
	await writeSwaps(db, [
		...swaps(db).filter((e) => e.name !== name),
		{ name, aside, start, ...(upgrade ? { upgrade } : {}) }
	]);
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
			.catch((err: unknown) => log.warn({ err, name: aside }, 'old container not removed'));
		// a version change ends its entry itself, once the database's row names the new volume
		if (!upgrade) await endSwap(name, db);
		return made;
	} catch (e) {
		emit(`Starting the previous ${name} again`);
		// a half-made new one has the name by now; none is there when its creation was refused
		await a
			.call('docker.container.action', { id: name, action: 'remove', timeoutSec: 10 }, SLOW)
			.catch(() => undefined);
		await putBack(a, { aside, name, start });
		await endSwap(name, db);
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

const exists = (a: Agent, id: string) =>
	a
		.call('docker.container.inspect', { id }, { timeoutMs: 20_000 })
		.then((c) => c as { state: string; mounts?: { type: string; source: string }[] })
		.catch(() => null);
const removeQuiet = async (a: Agent, id: string, stop = false) => {
	// a clean end first: a database starts on the same files afterwards
	if (stop)
		await a
			.call('docker.container.action', { id, action: 'stop', timeoutSec: 60 }, SLOW)
			.catch(() => undefined);
	await a
		.call('docker.container.action', { id, action: 'remove', timeoutSec: 10 }, SLOW)
		.catch(() => undefined);
};

/**
 * Panel start: each replacement written down and not ended is finished when its new container runs
 * (a version change: on the new volume, and `finishUpgrade` saves the row), otherwise undone. Other
 * containers, whatever their names, are left alone.
 */
export async function recoverSwaps(
	a: Agent = agent,
	{
		db = getDb(),
		finishUpgrade
	}: { db?: Db; finishUpgrade?: (upgrade: Upgrade) => void | Promise<void> } = {}
): Promise<number> {
	const list = swaps(db);
	if (!list.length) return 0;
	const all = (await a.call('docker.containers', { all: true, managed: false }, SLOW)).containers;
	// a version change first: the copies it made of the database go before it starts again
	const ordered = [...list.filter((e) => e.upgrade), ...list.filter((e) => !e.upgrade)];
	for (const e of ordered) {
		const now = await exists(a, e.name);
		if (e.upgrade) {
			for (const c of all)
				if (
					c.name.startsWith(`${e.name}${UPGRADE_FROM}`) ||
					c.name.startsWith(`${e.name}${UPGRADE_TO}`)
				)
					await removeQuiet(a, c.name, true);
			const moved =
				now?.state === 'running' &&
				(now.mounts ?? []).some((x) => x.type === 'volume' && x.source === e.upgrade!.volume);
			if (moved) {
				await finishUpgrade?.(e.upgrade);
				await removeQuiet(a, e.aside);
			} else {
				if (await exists(a, e.aside)) {
					if (now) await removeQuiet(a, e.name);
					await putBack(a, { aside: e.aside, name: e.name, start: e.start });
				}
				await a
					.call('docker.volume.remove', { name: e.upgrade.volume }, { timeoutMs: 60_000 })
					.catch(() => undefined);
			}
		} else if (await exists(a, e.aside)) {
			// the new one runs: only the old one is left to go; otherwise the old one comes back
			if (now?.state === 'running') await removeQuiet(a, e.aside);
			else {
				if (now) await removeQuiet(a, e.name);
				await putBack(a, { aside: e.aside, name: e.name, start: e.start });
			}
		}
		await endSwap(e.name, db);
	}
	return ordered.length;
}
