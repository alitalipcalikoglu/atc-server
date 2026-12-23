// The SSH server: its program and its restart, the same on every system but for the names in the
// profile.
import { mkdir } from 'node:fs/promises';
import { exec, type ExecOptions, type ExecResult } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { platform } from './index.ts';
import { forgetStarts } from './units.ts';

/** Runs `sshd` to read or test its settings. */
export async function sshd(args: string[], options: ExecOptions = {}): Promise<ExecResult> {
	// its unit makes this folder, so with socket activation it is missing until somebody connects
	await mkdir(platform().ssh.runtimeDir, { recursive: true, mode: 0o755 });
	return exec('sshd', args, { timeoutMs: 15_000, ...options });
}

/**
 * Applies tested settings. A restart and not a reload: Debian's unit reloads through /bin/kill, which
 * fails on some releases. Open sessions live on (KillMode=process).
 *
 * Where the socket takes the service along (Ubuntu: `RequiredBy=ssh.service`), a port change starts
 * the service twice, so the third change in ten seconds met systemd's limit of five starts: service
 * and socket were left failed and nobody could sign in. The starts are forgotten first, which also
 * brings both back from that state.
 */
export async function restartSsh(portChanged: boolean): Promise<void> {
	const { unit, socket } = platform().ssh;
	await forgetStarts(unit, ...(socket ? [socket] : []));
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

/**
 * Starts SSH with new settings and, when it does not start, puts the earlier ones back (`restore`)
 * and starts it with those: nobody may be locked out. The first error is the one thrown, unless SSH
 * starts with neither: then the administrator has to hear that before the session ends.
 */
export async function restartSshOrGoBack(
	portChanged: boolean,
	restore: () => Promise<void>
): Promise<void> {
	try {
		await restartSsh(portChanged);
	} catch (e) {
		await restore();
		const back = await restartSsh(portChanged).then(
			() => true,
			() => false
		);
		if (back) throw e;
		throw new AgentError('exec_failed', 'the SSH server does not start', {
			reason: 'ssh_down',
			unit: platform().ssh.unit
		});
	}
}
