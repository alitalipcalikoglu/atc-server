// The SSH server: its program and its restart, the same on every system but for the names in the
// profile.
import { mkdir } from 'node:fs/promises';
import { exec, type ExecOptions, type ExecResult } from '../exec.ts';
import { platform } from './index.ts';

/** Runs `sshd` to read or test its settings. */
export async function sshd(args: string[], options: ExecOptions = {}): Promise<ExecResult> {
	// its unit makes this folder, so with socket activation it is missing until somebody connects
	await mkdir(platform().ssh.runtimeDir, { recursive: true, mode: 0o755 });
	return exec('sshd', args, { timeoutMs: 15_000, ...options });
}

/**
 * Applies tested settings. A restart and not a reload: Debian's unit reloads through /bin/kill, which
 * fails on some releases. Open sessions live on (KillMode=process).
 */
export async function restartSsh(portChanged: boolean): Promise<void> {
	const { unit, socket } = platform().ssh;
	if (portChanged) {
		// socket activation: the socket listens on the configured port only after a daemon-reload;
		// a socket that is not in use stays off, starting it would stop the service
		await exec('systemctl', ['daemon-reload'], { timeoutMs: 30_000 }).catch(() => undefined);
		if (socket)
			await exec('systemctl', ['try-restart', socket], {
				timeoutMs: 30_000,
				okCodes: [0, 1, 5]
			}).catch(() => undefined);
	}
	await exec('systemctl', ['restart', unit], { timeoutMs: 30_000 });
}
