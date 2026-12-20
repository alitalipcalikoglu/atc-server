// Replaces a container by another one under the same name without a moment in which only the new one
// exists: the old one is renamed and stopped, and removed after the new one has started. When the new
// one cannot be created the old one gets its name back and runs again.
import { setTimeout as sleep } from 'node:timers/promises';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { log } from '#lib/server/log.js';

type Agent = Pick<typeof agent, 'call'>;
type Existing = { name: string; state: string };

const SET_ASIDE = /^(.+)-atc-old-\d+$/;
/**
 * Names a database has while its data moves to another version: the old data without a port, the new
 * one being filled. Both use volumes that belong to somebody else, so they go before anything starts.
 */
export const UPGRADE_FROM = '-atc-upgrade-from';
export const UPGRADE_TO = '-atc-upgrade-to';
const UPGRADING = /-atc-upgrade-(from|to)(-atc-old-\d+)?$/;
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
	emit: (line: string) => void
): Promise<{ id: string }> {
	const aside = `${name}-atc-old-${Date.now()}`;
	await a.call('docker.container.rename', { id: name, name: aside }, SLOW);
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
		return made;
	} catch (e) {
		emit(`Starting the previous ${name} again`);
		// a half-made new one has the name by now; none is there when its creation was refused
		await a
			.call('docker.container.action', { id: name, action: 'remove', timeoutSec: 10 }, SLOW)
			.catch(() => undefined);
		await putBack(a, { aside, name, start: state === 'running' || state === 'restarting' });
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

/** Panel start: a replacement the last stop cut short is undone, or finished when the new one is there. */
export async function recoverSwaps(a: Agent = agent): Promise<number> {
	const all = (await a.call('docker.containers', { all: true, managed: false }, SLOW)).containers;
	const containers = all.filter((c) => !UPGRADING.test(c.name));
	const names = new Set(containers.map((c) => c.name));
	let done = 0;
	for (const c of all)
		if (UPGRADING.test(c.name)) {
			// a clean end first: the database it was made from starts on the same files
			await a
				.call('docker.container.action', { id: c.name, action: 'stop', timeoutSec: 60 }, SLOW)
				.catch(() => undefined);
			await a.call(
				'docker.container.action',
				{ id: c.name, action: 'remove', timeoutSec: 10 },
				SLOW
			);
			done++;
		}
	for (const c of containers) {
		const name = SET_ASIDE.exec(c.name)?.[1];
		if (!name) continue;
		if (names.has(name))
			await a.call(
				'docker.container.action',
				{ id: c.name, action: 'remove', timeoutSec: 10 },
				SLOW
			);
		else await putBack(a, { aside: c.name, name, start: true });
		done++;
	}
	return done;
}
