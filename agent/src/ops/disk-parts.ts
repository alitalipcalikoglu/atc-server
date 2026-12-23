// What takes the main disk. One `du` over all the folders: it counts a file once, whatever groups it
// is in and however many names it has, and stays on the disk it began on.
import { realpath } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { dockerRoot } from './docker-engine.ts';
import { exec } from '../exec.ts';
import { askDisk, type DiskAsk } from '../../../src/lib/shared/node/disk-ask.ts';

type Du = (paths: string[], signal?: AbortSignal) => Promise<string>;
const du: Du = async (paths, signal) =>
	(
		await exec('du', ['-sx', '-B1', '--null', '--', ...paths], {
			timeoutMs: 600_000,
			worker: true,
			signal,
			// a file that went away while it was counted
			okCodes: [0, 1]
		})
	).stdout;

export async function diskParts(
	parts: Record<string, string[]>,
	{ ask = askDisk, run = du, signal }: { ask?: DiskAsk; run?: Du; signal?: AbortSignal } = {}
): Promise<Record<string, number | null>> {
	const out: Record<string, number | null> = {};
	const main = (await ask('/'))?.disk;
	const groupOf = new Map<string, string>();
	for (const [name, paths] of Object.entries(parts)) {
		out[name] = 0;
		for (const path of paths) {
			// asked first: a disk that does not answer is not touched
			const disk = await ask(path).then(
				(a) => (a ? a.disk : null),
				(e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? 'none' : null)
			);
			if (disk === null) out[name] = null;
			if (disk !== main) continue;
			const real = await realpath(path).catch(() => null);
			if (real && !groupOf.has(real)) groupOf.set(real, name);
		}
	}
	if (groupOf.size === 0) return out;
	// the innermost first: a folder counted already is left out of the one around it
	const paths = [...groupOf.keys()].sort((a, b) => b.split('/').length - a.split('/').length);
	const sizes = new Map(
		(await run(paths, signal)).split('\0').flatMap((line) => {
			const tab = line.indexOf('\t');
			return tab > 0 ? [[line.slice(tab + 1), Number(line.slice(0, tab))] as const] : [];
		})
	);
	for (const [path, name] of groupOf) {
		const before = out[name];
		// one that is not in the answer went away meanwhile
		if (typeof before === 'number') out[name] = before + (sizes.get(path) ?? 0);
	}
	return out;
}

defineOp('disk.parts', async ({ parts, docker }, ctx) => {
	const all = docker
		? { ...parts, [docker]: [...(parts[docker] ?? []), await dockerRoot()] }
		: parts;
	return { parts: await diskParts(all, { signal: ctx.signal }) };
});
