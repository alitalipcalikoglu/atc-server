// The SSH server: its program and its restart, the same on every system but for the names in the
// profile.
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '../../../src/lib/shared/error-message.ts';
import { cleanup } from '../cancel.ts';
import { mkdir } from 'node:fs/promises';
import { exec, type ExecOptions, type ExecResult } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { portReach } from '../../../src/lib/shared/firewall.ts';
import { platform } from './index.ts';
import type { Firewall } from './types.ts';
import type { FirewallRule } from '../../../src/lib/shared/agent/ops/schemas.ts';
import { log } from '../log.ts';
import { notUndone } from '../undone.ts';

/** The comment of the rule the panel adds for the SSH port. */
export const SSH_RULE = 'ssh (atc)';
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
 *
 * Socket activation: the socket listens on the configured port only after a daemon-reload; a socket
 * that is not in use stays off, starting it would stop the service.
 */
export async function restartSsh(portChanged: boolean, listenOn?: number): Promise<void> {
	const { unit, socket } = platform().ssh;
	await forgetStarts(unit, ...(socket ? [socket] : []));
	if (portChanged) {
		await exec('systemctl', ['daemon-reload'], { timeoutMs: 30_000 }).catch((err: unknown) =>
			log.warn({ err }, 'systemd did not read its units again before SSH moved')
		);
		if (socket)
			await exec('systemctl', ['try-restart', socket], {
				timeoutMs: 30_000,
				okCodes: [0, 1, 5]
			}).catch((err: unknown) => log.warn({ err, socket }, 'the SSH socket did not restart'));
	}
	await exec('systemctl', ['restart', unit], { timeoutMs: 30_000 });
	// The settings say where SSH should listen, not where it does: with socket activation the
	// socket holds the port, and one that did not follow leaves SSH on the old port while the
	// answer names the new one. Asked of the system itself.
	if (listenOn !== undefined && !(await listensOn(listenOn)))
		throw new AgentError(
			'exec_failed',
			`SSH does not listen on port ${listenOn} after its restart`,
			{
				reason: 'ssh_not_listening',
				port: listenOn
			}
		);
}

/** How long SSH gets to open its port after a restart. */
export const LISTEN_WAIT = { ms: 6_000, everyMs: 300 };

/** Whether something listens for TCP on `port`, looked at until it does or the wait is over. */
export async function listensOn(port: number): Promise<boolean> {
	const until = Date.now() + LISTEN_WAIT.ms;
	for (;;) {
		const r = await exec('ss', ['-H', '-ltn', `sport = :${port}`], {
			timeoutMs: 5_000
		}).catch(() => null);
		// a system without `ss` cannot be asked: the restart itself is the answer there
		if (r === null) return true;
		if (r.stdout.trim() !== '') return true;
		if (Date.now() >= until) return false;
		await sleep(LISTEN_WAIT.everyMs);
	}
}

/**
 * Starts SSH with new settings and, when it does not start, puts the earlier ones back (`restore`)
 * and starts it with those: nobody may be locked out. The first error is the one thrown, unless SSH
 * starts with neither: then the administrator has to hear that before the session ends.
 */
export async function restartSshOrGoBack(
	portChanged: boolean,
	restore: () => Promise<void>,
	listenOn?: number
): Promise<void> {
	try {
		await restartSsh(portChanged, listenOn);
	} catch (e) {
		// under a signal of its own: a cancelled op must not leave the server without SSH
		const back = await cleanup(async () => {
			// settings that cannot be put back are no reason to leave SSH stopped: it is started all
			// the same, and both failures are told (before: the second one hid the first,
			// and SSH was not started at all)
			const notRestored = await restore().then(
				() => null,
				(err: unknown) => err
			);
			const up = await restartSsh(portChanged).then(
				() => true,
				() => false
			);
			return { notRestored, up };
		});
		if (!back.up)
			throw new AgentError('exec_failed', 'the SSH server does not start', {
				reason: 'ssh_down',
				unit: platform().ssh.unit
			});
		if (back.notRestored !== null)
			throw notUndone(e, [{ what: 'the SSH settings', err: back.notRestored }]);
		throw e;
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
	firewall: Pick<Firewall, 'status' | 'allow' | 'remove'> = platform().firewall
): Promise<() => Promise<void>> {
	const key = (r: FirewallRule) => [r.to, r.action, r.direction, r.from, r.v6, r.comment].join('|');
	let had: Set<string> | null = null;
	/**
	 * Takes away what this call added, and nothing that was there before it: when SSH does not
	 * start on the new port and goes back, the port stayed open to everybody.
	 */
	const shut = async (): Promise<void> => {
		if (had === null) return;
		// numbers move with every removal: looked up again each time
		for (let i = 0; i < 8; i++) {
			const mine = (await firewall.status()).rules.find(
				(r) => r.comment === SSH_RULE && !had!.has(key(r))
			);
			if (!mine) return;
			await firewall.remove(mine.num);
		}
	};
	try {
		const before = await firewall.status();
		if (!before.active) return shut;
		had = new Set(before.rules.map(key));
		await firewall.allow(port, SSH_RULE);
		const now = await firewall.status();
		if (portReach(now.rules, port, now.defaultIncoming) === 'closed')
			throw new Error('a rule that comes before it still refuses the port');
		return shut;
	} catch (e) {
		// a cancelled change as well: no command starts any more under its signal
		await cleanup(restore);
		await cleanup(shut).catch((err: unknown) =>
			log.error({ err, port }, 'the rule added for the new SSH port was not removed')
		);
		throw new AgentError(
			'exec_failed',
			`the firewall does not let port ${port} in, SSH stays on its port: ${errMessage(e)}`,
			{ reason: 'ssh_port_shut', port }
		);
	}
}
