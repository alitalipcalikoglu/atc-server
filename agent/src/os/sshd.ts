// The SSH server: its program and its restart, the same on every system but for the names in the
// profile.
import { cleanup } from '../cancel.ts';
import { mkdir } from 'node:fs/promises';
import { exec, type ExecOptions, type ExecResult } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { portReach } from '../../../src/lib/shared/firewall.ts';
import { platform } from './index.ts';
import type { Firewall } from './types.ts';
import { forgetStarts } from './units.ts';

/** What `sshd` says when the folder it drops its rights in is not there. */
const NO_RUNTIME_DIR = /Missing privilege separation directory/;

/**
 * Runs `sshd` to read or test its settings. Its unit makes the folder it needs and takes it away
 * when the service stops, so with socket activation it is missing until somebody connects, and it
 * can go between making it here and the start of the program (a restart of SSH at that moment:
 * seen in the system test of Ubuntu 26.04, 2026-12-24). It is made again and the program asked once
 * more; any other failure is the answer.
 */
export async function sshd(args: string[], options: ExecOptions = {}): Promise<ExecResult> {
	const dir = platform().ssh.runtimeDir;
	for (let attempt = 1; ; attempt++) {
		await mkdir(dir, { recursive: true, mode: 0o755 });
		try {
			return await exec('sshd', args, { timeoutMs: 15_000, ...options });
		} catch (e) {
			const stderr = e instanceof AgentError ? (e.detail as { stderr?: unknown })?.stderr : '';
			if (attempt >= 3 || typeof stderr !== 'string' || !NO_RUNTIME_DIR.test(stderr)) throw e;
		}
	}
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
		// under a signal of its own: a cancelled op must not leave the server without SSH
		const back = await cleanup(async () => {
			await restore();
			return restartSsh(portChanged).then(
				() => true,
				() => false
			);
		});
		if (back) throw e;
		throw new AgentError('exec_failed', 'the SSH server does not start', {
			reason: 'ssh_down',
			unit: platform().ssh.unit
		});
	}
}

/**
 * Lets the port SSH moves to through the firewall, before SSH moves there. When the rule cannot be
 * added, the firewall cannot be asked, or the port is still shut afterwards (an earlier rule refuses
 * it), the settings go back (`restore`) and SSH stays where it is. Audit 2026-12-23: the failure was
 * swallowed and sshd moved to a port the firewall kept shut; a firewall that could not be asked left
 * the new settings in their file, in force at the next start.
 */
export async function openSshPort(
	port: number,
	restore: () => Promise<void>,
	firewall: Pick<Firewall, 'status' | 'allow'> = platform().firewall
): Promise<void> {
	try {
		if (!(await firewall.status()).active) return;
		await firewall.allow(port, 'ssh (atc)');
		const now = await firewall.status();
		if (portReach(now.rules, port, now.defaultIncoming) === 'closed')
			throw new Error('a rule that comes before it still refuses the port');
	} catch (e) {
		await restore();
		throw new AgentError(
			'exec_failed',
			`the firewall does not let port ${port} in, SSH stays on its port: ${e instanceof Error ? e.message : String(e)}`,
			{ reason: 'ssh_port_shut', port }
		);
	}
}
