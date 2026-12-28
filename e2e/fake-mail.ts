// TEST ONLY: the mail server of the stand-in for the agent (e2e/fake-agent.ts): one mail that waits,
// one address shut out, and the mailboxes of the files the panel wrote for it.
import type { OpResult } from '../src/lib/shared/agent/ops.ts';
import { handleFs } from './fake-fs.ts';
import { str } from './fake-host.ts';

let queue: OpResult<'mail.queue'>['messages'] = [
	{
		id: '3CB96144A2E',
		arrivedAt: '2026-12-26T00:00:00.000Z',
		size: 306,
		sender: 'info@example.test',
		recipients: [
			{
				address: 'b@other.test',
				reason: 'connect to mx.other.test[198.51.100.26]:25: Connection timed out'
			}
		]
	}
];
let bans = ['203.0.113.9'];
/** The folder of its stack, known from the certificate that is brought there at every start. */
let dir = '';

/** The addresses in the file of accounts, `address|hash` in each line. */
function accounts(): string[] {
	const path = `${dir}/config/postfix-accounts.cf`;
	try {
		const { content } = handleFs('fs.read', { path }, () => undefined) as { content: string };
		return content.split('\n').flatMap((l) => (l.includes('|') ? [l.split('|')[0]] : []));
	} catch {
		return [];
	}
}

/** The operations answered here; null for any other. */
export function handleMail(op: string, p: Record<string, unknown>): Record<string, unknown> | null {
	switch (op) {
		case 'mail.cert.sync':
			dir = str(p.dir);
			return {
				source: 'authority',
				notAfter: new Date(Date.now() + 60 * 86_400_000).toISOString(),
				changed: false
			};
		case 'mail.queue':
			return { total: queue.length, messages: queue };
		case 'mail.queue.act':
			if (p.action === 'delete') queue = queue.filter((q) => p.id !== null && q.id !== p.id);
			return { ok: true };
		case 'mail.test':
			// an address that starts with `reddet` is refused the way Outlook.com does it
			return str(p.to).startsWith('reddet')
				? {
						status: 'bounced',
						relay: 'mx.other.test',
						reply:
							"host mx.other.test[198.51.100.26] said: 550 5.7.1 Unfortunately, messages from [203.0.113.34] weren't sent. Please contact your Internet service provider since part of their network is on our block list (S3150)."
					}
				: { status: 'sent', relay: 'mx.other.test', reply: '250 OK' };
		case 'mail.reports':
		case 'mail.reports.read':
			return { mails: [] };
		case 'mail.boxes':
			return { boxes: accounts().map((address) => ({ address, usedKb: 12 * 1024 })) };
		case 'mail.sent':
			return { senders: [] };
		case 'mail.bans':
			return { addresses: bans };
		case 'mail.unban':
			bans = bans.filter((a) => a !== p.address);
			return { ok: true };
		default:
			return null;
	}
}
