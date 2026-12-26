// The reports other servers send about the mail of a domain (DMARC), read out of the mailbox they
// arrive in. Mail from strangers is handed on as it is: the panel, which has no rights here, opens it.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { inMail, type InMail } from './mail-queue.ts';
import { defineOp } from './registry.ts';

const LISTED = 500;

const rowsOf = (out: string): Record<string, string>[] => {
	const rows: unknown = JSON.parse(out || '[]');
	return Array.isArray(rows) ? (rows as Record<string, string>[]) : [];
};

export async function listReports(
	p: { box: string; to: string; days: number },
	run: InMail
): Promise<OpResult<'mail.reports'>> {
	const query = ['mailbox', '*', 'HEADER', 'To', p.to, 'SAVEDSINCE', `${p.days}d`];
	const out = await run([
		...['doveadm', '-f', 'json', 'fetch', '-u', p.box, 'mailbox-guid uid guid size.physical'],
		...query
	]);
	return {
		mails: rowsOf(out)
			.map((r) => ({
				folder: r['mailbox-guid'] ?? '',
				uid: Number(r.uid),
				guid: r.guid ?? '',
				size: Number(r['size.physical'])
			}))
			.slice(-LISTED)
	};
}

export async function readReports(
	p: { box: string; folder: string; uids: number[] },
	run: InMail
): Promise<OpResult<'mail.reports.read'>> {
	const out = await run([
		...['doveadm', '-f', 'json', 'fetch', '-u', p.box, 'uid text'],
		...['mailbox-guid', p.folder, 'uid', p.uids.join(',')]
	]);
	return { mails: rowsOf(out).map((r) => ({ uid: Number(r.uid), text: r.text ?? '' })) };
}

defineOp('mail.reports', async (p) => listReports(p, await inMail()));
defineOp('mail.reports.read', async (p) => readReports(p, await inMail()));
