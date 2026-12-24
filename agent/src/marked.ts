// Processes found by a variable in their environment, wherever they run. A command started inside
// a container (`docker exec`) is no child of the agent: ending the docker client leaves it running
// in the container until it next touches its pipe. With a mark of its own in its environment it is
// found from the host, where root reads the environment of every process, and ended there; nothing
// inside the container is needed for it (audit 2026-12-23).
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** The variable a marked command carries; its value is one random id for each run. */
export const EXEC_MARK = 'ATC_EXEC_ID';

/** The processes whose environment has `name=value`, this process and its parent left out. */
export async function markedPids(name: string, value: string, proc = '/proc'): Promise<number[]> {
	const wanted = `${name}=${value}`;
	const found: number[] = [];
	for (const entry of await readdir(proc).catch(() => [])) {
		if (!/^\d+$/.test(entry)) continue;
		const pid = Number(entry);
		if (pid === process.pid) continue;
		const env = await readFile(`${proc}/${entry}/environ`, 'utf8').catch(() => '');
		if (env.split('\0').includes(wanted)) found.push(pid);
	}
	return found;
}

/**
 * Ends every process that carries the mark: SIGTERM, and SIGKILL for what is left after `graceMs`.
 * `skip`: processes that carry it too and are ended another way (the docker client itself).
 * Resolves with how many were told to end.
 */
export async function endMarked(
	name: string,
	value: string,
	o: { graceMs?: number; skip?: readonly number[]; proc?: string } = {}
): Promise<number> {
	const send = (pids: readonly number[], signal: NodeJS.Signals): void => {
		for (const pid of pids) {
			try {
				process.kill(pid, signal);
			} catch {
				/* gone */
			}
		}
	};
	const marked = async (): Promise<number[]> =>
		(await markedPids(name, value, o.proc)).filter((pid) => !o.skip?.includes(pid));
	const first = await marked();
	if (first.length === 0) return 0;
	send(first, 'SIGTERM');
	const until = Date.now() + (o.graceMs ?? 3000);
	let left = first;
	while (left.length > 0 && Date.now() < until) {
		await delay(100);
		left = await marked();
	}
	if (left.length > 0) {
		send(left, 'SIGKILL');
		// what one of them started between the last look and its end
		await delay(50);
		send(await marked(), 'SIGKILL');
	}
	return first.length;
}
