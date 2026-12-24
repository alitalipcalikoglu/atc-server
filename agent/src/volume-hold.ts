// A Docker volume with driver options (NFS, CIFS, a bind to another folder, a disk) is mounted by
// Docker only while a container that uses it runs: its folder under /var/lib/docker/volumes is
// empty for the rest of the time. A backup of a stack that is down, or stopped for the copy, read
// that empty folder and counted as whole (audit 2026-12-23). For the time of the copy the agent
// mounts such a volume the way Docker does, at the place Docker does, and takes it off again.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { mountPoints } from './mounts.ts';
import { RUN_DIR } from './run-sweep.ts';

export const HOLDS_DIR = `${RUN_DIR}/volume-holds`;

export type VolumeInfo = {
	Driver: string;
	Mountpoint: string;
	Options?: Record<string, string> | null;
};

/**
 * The `mount` call that puts a volume where Docker puts it, with Docker's own options; null when
 * there is nothing to mount: an ordinary volume, another driver (its plugin mounts it), or memory
 * (tmpfs), which holds nothing while no container runs.
 */
export function mountArgs(v: VolumeInfo): string[] | null {
	const o = v.Options ?? {};
	if (v.Driver !== 'local' || Object.keys(o).length === 0) return null;
	const type = o.type ?? 'none';
	if (type === 'tmpfs' || !o.device) return null;
	// -i: no helper program, the options as they are, which is how Docker itself mounts
	return ['-i', '-t', type, ...(o.o ? ['-o', o.o] : []), '--', o.device, v.Mountpoint];
}

type Deps = {
	dir?: string;
	mounted?: () => Promise<readonly string[]>;
	run?: (cmd: string, args: string[]) => Promise<unknown>;
};
const depsOf = (d: Deps) => ({
	dir: d.dir ?? HOLDS_DIR,
	mounted: d.mounted ?? mountPoints,
	run: d.run ?? ((cmd: string, args: string[]) => exec(cmd, args, { timeoutMs: 120_000 }))
});

/** Mounts the volume unless Docker has it mounted; true when this call did. */
export async function holdVolume(name: string, v: VolumeInfo, deps: Deps = {}): Promise<boolean> {
	const { dir, mounted, run } = depsOf(deps);
	const args = mountArgs(v);
	if (!args || (await mounted()).includes(v.Mountpoint)) return false;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	// written first: an agent that ends right after the mount finds it when it is back
	await writeFile(join(dir, name), v.Mountpoint, { mode: 0o600 });
	try {
		await run('mount', args);
	} catch (e) {
		await rm(join(dir, name), { force: true });
		throw e;
	}
	return true;
}

/** Takes off what `holdVolume` mounted; nothing for a volume it did not mount. */
export async function releaseVolume(name: string, deps: Deps = {}): Promise<boolean> {
	const { dir, mounted, run } = depsOf(deps);
	const point = await readFile(join(dir, name), 'utf8').catch(() => null);
	if (point === null) return false;
	// one mount of ours is taken off; one Docker put on top since then stays for its container
	if ((await mounted()).includes(point)) await run('umount', ['--', point]);
	await rm(join(dir, name), { force: true });
	return true;
}

/** Agent start: the volumes an agent that ended during a backup had mounted. */
export async function releaseHeldVolumes(deps: Deps = {}): Promise<string[]> {
	const { dir } = depsOf(deps);
	const done: string[] = [];
	for (const name of await readdir(dir).catch(() => []))
		await releaseVolume(name, deps).then(
			() => void done.push(name),
			(err: unknown) => log.warn({ err, name }, 'a volume mounted for a backup is still mounted')
		);
	return done;
}
