// The units of the remote disks: which there are, switched on, their folder, why one failed.
import { mkdir, readdir } from 'node:fs/promises';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { exec } from '../exec.ts';
import { mountPoints } from '../mounts.ts';
import { DISKS_DIR, failureLine, unitName } from './remote-disk-config.ts';

export const remoteDiskNames = (): Promise<string[]> => readdir(DISKS_DIR).catch(() => []);
export const isMounted = async (path: string): Promise<boolean> =>
	(await mountPoints()).includes(path);

/** Asks systemd, or tells it something that may find nothing to do (a unit that is not there). */
export const systemctl = (args: string[], timeoutMs = 100_000) =>
	exec('systemctl', args, { timeoutMs, okCodes: [0, 1, 3, 4, 5] });
/**
 * Tells systemd something that must happen. The loose codes above are what a question needs; used
 * for changes too, an `enable` that failed left a disk that mounted now and not after the next
 * restart of the server, with the job ended as done (audit 2026-12-23).
 */
export const systemctlDo = (args: string[], timeoutMs = 100_000) =>
	exec('systemctl', args, { timeoutMs });

/** Enables the unit and looks whether systemd has it so: it starts with the server, or it does not. */
export async function enableUnit(name: string): Promise<void> {
	await systemctlDo(['enable', unitName(name)]);
	const r = await systemctl(['is-enabled', unitName(name)]);
	if (!enabledState(r.stdout))
		throw new AgentError(
			'exec_failed',
			`${unitName(name)} is not set to start with the server (${r.stdout.trim() || 'no answer'})`
		);
}
/** What `systemctl is-enabled` says of a unit that starts with the server. */
export const enabledState = (out: string): boolean =>
	/^(enabled|enabled-runtime)$/.test(out.trim());

/** What the user is told when the empty mount folder could not be closed to writing. */
export const UNGUARDED_FOLDER =
	'the empty folder could not be closed to writing (the file system refuses it): while the disk is not connected, what is written there lands on the disk of the server';

/**
 * Creates the empty mount folder. `+i` is refused by some file systems, which is no reason to
 * stop; false then, so that the owner hears that the folder is not guarded.
 */
export async function prepareFolder(path: string): Promise<boolean> {
	if (await isMounted(path)) return true;
	await mkdir(path, { recursive: true, mode: 0o755 });
	if ((await readdir(path)).length > 0)
		throw new AgentError('conflict', `${path}: the folder is not empty`);
	const r = await exec('chattr', ['+i', path], { okCodes: [0, 1] }).catch(() => null);
	return r?.code === 0;
}

export async function unitError(name: string): Promise<string | null> {
	const r = await exec(
		'journalctl',
		['-u', unitName(name), '-o', 'cat', '-n', '30', '--no-pager'],
		{ okCodes: [0, 1] }
	);
	return failureLine(
		r.stdout
			.split('\n')
			.filter((l) => !l.startsWith('atc-disk-') && !/ATC remote disk|^umount: /.test(l))
			.join('\n')
	);
}

/** Disks systemd stopped trying: when the next try is (null: none, it needs a hand). */
export const retries = new Map<string, { tries: number; at: number | null }>();
export const retryAt = (name: string): string | null | undefined => {
	const r = retries.get(name);
	return r && (r.at === null ? null : new Date(r.at).toISOString());
};

/** The unit of a disk as it was written last, kept beside its secrets (see `unitRepair`). */
export const UNIT_COPY = 'unit';
