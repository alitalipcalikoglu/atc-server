// What the mail server is watched by: how full its mailboxes are, who sends how much, and whom its
// guard (Fail2ban, in the same container) shut out after wrong passwords.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { inMail } from './mail-queue.ts';
import { defineOp } from './registry.ts';

const LOG = '/var/log/mail/mail.log';
/** Lines of the log looked through; about ten are written for one mail. */
const LOG_LINES = 20_000;

/** `doveadm -f json quota get -A`: a line for the size and one for the number of mails. */
export function parseBoxes(out: string): OpResult<'mail.boxes'> {
	type Row = { username: string; type: string; value: string };
	const rows = JSON.parse(out || '[]') as Row[];
	return {
		boxes: rows
			.filter((r) => r.type === 'STORAGE')
			.map((r) => ({ address: r.username, usedKb: Number(r.value) || 0 }))
	};
}

/**
 * Recipients per signed-in mailbox. The line of the sign-in names the mailbox, the line of the
 * queue the number of recipients; the queue writes its line again at every new try. Other lines
 * repeat what a stranger wrote into a mail (`message-id=<…>`): only these two are believed, whole.
 */
export function sentIn(log: string, since: number): OpResult<'mail.sent'> {
	const owner = new Map<string, string>();
	const counted = new Map<string, number>();
	for (const line of log.split('\n')) {
		const m = /^(\S+) \S+ postfix\/(\S+)\[\d+\]: ([0-9A-Za-z]{5,24}): (.*)$/.exec(line);
		if (!m || !(Date.parse(m[1] ?? '') >= since)) continue;
		const [, , service = '', id = '', said = ''] = m;
		if (/(^|\/)smtpd$/.test(service)) {
			const user = /^client=[^,\s]+, sasl_method=[^,\s]+, sasl_username=([^,\s]+)/.exec(said)?.[1];
			if (user && !owner.has(id)) owner.set(id, user.toLowerCase());
		} else if (service === 'qmgr') {
			const recipients = /, size=\d+, nrcpt=(\d+) \(queue active\)$/.exec(said)?.[1];
			if (recipients) counted.set(id, Number(recipients));
		}
	}
	const sums = new Map<string, number>();
	for (const [id, user] of owner) sums.set(user, (sums.get(user) ?? 0) + (counted.get(id) ?? 0));
	return { senders: [...sums].map(([address, recipients]) => ({ address, recipients })) };
}

/** `fail2ban-client banned`: `[{'dovecot': ['192.0.2.1']}, {'postfix': []}]`. */
export function parseBans(out: string): OpResult<'mail.bans'> {
	const lists = [...out.matchAll(/'[\w-]+': \[([^\]]*)\]/g)].map((m) => m[1] ?? '');
	const all = lists.flatMap((l) => [...l.matchAll(/'([0-9a-fA-F.:]+)'/g)].map((m) => m[1] ?? ''));
	return { addresses: [...new Set(all)].sort() };
}

defineOp('mail.boxes', async () =>
	parseBoxes(await (await inMail())(['doveadm', '-f', 'json', 'quota', 'get', '-A']))
);
defineOp('mail.sent', async ({ minutes }) => {
	const run = await inMail();
	const wanted = `tail -n ${LOG_LINES} ${LOG} | grep -E 'sasl_username=|nrcpt=' || true`;
	return sentIn(await run(['sh', '-c', wanted]), Date.now() - minutes * 60_000);
});
defineOp('mail.bans', async () => parseBans(await (await inMail())(['fail2ban-client', 'banned'])));
defineOp('mail.unban', async ({ address }) => {
	await (
		await inMail()
	)(['fail2ban-client', 'unban', address]);
	return { ok: true };
});
