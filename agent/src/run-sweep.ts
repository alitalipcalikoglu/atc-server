// What an agent that was ended in the middle of its work left in /run/atc-server. A backup or a
// trial of a remote disk works in a folder there that holds the password of the repository or the
// key of the disk, and removes it when it is done; an agent that is restarted, crashes or is ended
// for its memory never gets there, and the unit keeps the folder across restarts
// (RuntimeDirectoryPreserve). Nothing swept them: the secrets stayed readable by root as plain
// files until the server restarted, and the folders piled up (audit 2026-12-23).
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './exec.ts';
import { log } from './log.ts';
import { mountPoints } from './mounts.ts';
import { mountsWithin } from '../../src/lib/shared/node/disk-ask.ts';

export const RUN_DIR = '/run/atc-server';
/** `restic-`, `disk-` and `disk-old-` with the twelve hex digits they are made with: nothing else. */
const LEFT_BEHIND = /^(?:restic|disk|disk-old)-[0-9a-f]{12}$/;

type SweepOptions = {
	dir?: string;
	/** Only what was made before this moment: the folders of this agent's own work stay. */
	before?: number;
	mounted?: () => Promise<readonly string[]>;
	unmount?: (path: string) => Promise<unknown>;
};

/**
 * Removes the work folders of an agent that is gone. Called once no worker of that agent is left
 * (worker-process.ts): a backup that still runs reads its password from there. A trial of a disk
 * may have left the disk mounted inside its folder; it is taken off first, and a folder that still
 * holds a mount is left alone: removing it would remove what is on the disk.
 */
export async function sweepRunFolders(o: SweepOptions = {}): Promise<string[]> {
	const dir = o.dir ?? RUN_DIR;
	const before = o.before ?? Date.now() - process.uptime() * 1000;
	const mounted = o.mounted ?? mountPoints;
	const unmount =
		o.unmount ?? ((path: string) => exec('umount', ['-l', path], { okCodes: [0, 1, 32] }));
	const removed: string[] = [];
	for (const name of await readdir(dir).catch(() => [])) {
		if (!LEFT_BEHIND.test(name)) continue;
		const path = join(dir, name);
		try {
			const st = await lstat(path);
			if (!st.isDirectory() || st.mtimeMs >= before) continue;
			for (const at of mountsWithin(await mounted(), path)) await unmount(at);
			if (mountsWithin(await mounted(), path).length > 0) {
				log.warn({ path }, 'left in place: a disk is still mounted in it');
				continue;
			}
			await rm(path, { recursive: true, force: true });
			removed.push(name);
		} catch (err) {
			log.warn({ err, path }, 'a work folder of the previous agent could not be removed');
		}
	}
	return removed;
}
