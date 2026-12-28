// The mail program a server may have of its own (many images come with Postfix). It holds port 25,
// so the mail server of the panel cannot start beside it: the set-up offers to switch it off.
import { setTimeout as sleep } from 'node:timers/promises';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { LocalMail } from '#lib/mail.js';

const PROGRAMS: readonly LocalMail[] = [
	{ unit: 'postfix.service', name: 'Postfix' },
	{ unit: 'exim4.service', name: 'Exim' },
	{ unit: 'sendmail.service', name: 'Sendmail' },
	{ unit: 'opensmtpd.service', name: 'OpenSMTPD' },
	{ unit: 'dovecot.service', name: 'Dovecot' }
];

/** Those that run; asked for only when a port of mail is taken. */
export async function localMail(a: AgentLike = agent): Promise<LocalMail[]> {
	const active = await Promise.all(
		PROGRAMS.map(({ unit }) =>
			a.call('service.get', { name: unit }).then(
				(s) => s.active === 'active',
				(e: unknown) => {
					if (e instanceof AgentError && e.code === 'not_found') return false;
					throw e;
				}
			)
		)
	);
	return PROGRAMS.filter((_, i) => active[i]);
}

/**
 * Stops them and keeps them from starting with the server; the packages and their settings stay.
 * Returns the ports still taken a moment later: another program holds those.
 */
export async function stopLocalMail(
	busy: () => Promise<number[]>,
	a: AgentLike = agent,
	waitMs = 10_000
): Promise<number[]> {
	for (const { unit } of await localMail(a)) {
		await a.call('service.action', { name: unit, action: 'disable' }, { timeoutMs: 120_000 });
		await a.call('service.action', { name: unit, action: 'stop' }, { timeoutMs: 120_000 });
	}
	const until = Date.now() + waitMs;
	let left = await busy();
	while (left.length && Date.now() < until) {
		await sleep(500);
		left = await busy();
	}
	return left;
}
