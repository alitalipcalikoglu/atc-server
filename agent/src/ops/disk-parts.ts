// What takes the main disk. One `du` over all the folders: it counts a file once, whatever groups it
// is in and however many names it has, and stays on the disk it began on.
import { realpath } from 'node:fs/promises';
import { defineOp } from './registry.ts';
import { dockerRoot } from './docker-engine.ts';
import { exec } from '../exec.ts';
import { askDisk, type DiskAsk } from '../../../src/lib/shared/node/disk-ask.ts';

type Du = (
	paths: string[],
	signal?: AbortSignal
) => Promise<{ code: number; stdout: string; stderr: string }>;
const du: Du = (paths, signal) =>
	exec('du', ['-sx', '-B1', '--null', '--', ...paths], {
		timeoutMs: 600_000,
		worker: true,
		signal,
		// 1: something was not counted; what it was is in its messages
		okCodes: [0, 1]
	});

/**
 * The folders whose size is too small by what `du` could not read. A file that went away meanwhile is
 * no loss; a message that names none of the folders may be about any of them.
 */
export function notWhole(
	{ code, stderr }: { code: number; stderr: string },
	paths: readonly string[]
): string[] {
	if (code === 0) return [];
	const missed = new Set<string>();
	for (const line of stderr.split('\n')) {
		if (!line.trim() || line.endsWith(': No such file or directory')) continue;
		// the innermost first, as they are given
		const at = paths.find((p) => ["'", '/'].some((end) => line.includes(`'${p}${end}`)));
		if (!at) return [...paths];
		missed.add(at);
	}
	return stderr.trim() ? [...missed] : [...paths];
}

export type Parts = {
	/** Null: not measured at all. */
	parts: Record<string, number | null>;
	/** Those that take at least what is said: something in them could not be read. */
	incomplete: string[];
};

export async function diskParts(
	parts: Record<string, string[]>,
	{ ask = askDisk, run = du, signal }: { ask?: DiskAsk; run?: Du; signal?: AbortSignal } = {}
): Promise<Parts> {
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
	if (groupOf.size === 0) return { parts: out, incomplete: [] };
	// the innermost first: a folder counted already is left out of the one around it
	const paths = [...groupOf.keys()].sort((a, b) => b.split('/').length - a.split('/').length);
	const said = await run(paths, signal);
	const sizes = new Map(
		said.stdout.split('\0').flatMap((line) => {
			const tab = line.indexOf('\t');
			return tab > 0 ? [[line.slice(tab + 1), Number(line.slice(0, tab))] as const] : [];
		})
	);
	for (const [path, name] of groupOf) {
		const before = out[name];
		// one that is not in the answer went away meanwhile
		if (typeof before === 'number') out[name] = before + (sizes.get(path) ?? 0);
	}
	const incomplete = new Set(notWhole(said, paths).map((p) => groupOf.get(p)!));
	return { parts: out, incomplete: [...incomplete].filter((name) => out[name] !== null) };
}

defineOp('disk.parts', async ({ parts, docker }, ctx) => {
	const all = docker
		? { ...parts, [docker]: [...(parts[docker] ?? []), await dockerRoot()] }
		: parts;
	return diskParts(all, { signal: ctx.signal });
});
