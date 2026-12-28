// The way out of the mail server: what waits to go out, and one mail to try the way.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import { MAIL_TEST_KIND } from '#lib/jobs.js';
import type { MailQueueView } from '#lib/mail.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import { besideMail } from './turn.js';
import { getMail } from './store.js';

const TEST_MS = 90_000;
export const mailQueue = (via: AgentLike = agent): Promise<MailQueueView> =>
	via.call('mail.queue', {}, { timeoutMs: 45_000 });

export async function actOnQueue(
	action: 'flush' | 'delete',
	id: string | null,
	via: AgentLike = agent
): Promise<void> {
	// not while a restore puts another queue in its place
	await besideMail(() => via.call('mail.queue.act', { action, id }, { timeoutMs: 45_000 }));
}

/** No server was reached at port 25: most providers close it until they are asked. */
const portClosed = (r: OpResult<'mail.test'>): boolean =>
	r.relay === null &&
	/:25: (Connection timed out|No route|Network is unreachable|Connection refused)/.test(r.reply);

export function testMail(from: string, to: string, via: AgentLike = agent): Job {
	const host = getMail()?.hostname ?? '';
	const subject = m.mail_test_subject({ host });
	const text = m.mail_test_text({ host });
	const texts = {
		deferred: m.mail_test_deferred,
		bounced: m.mail_test_bounced,
		closed: m.mail_test_port25,
		waiting: m.mail_test_waiting
	};
	return startJob(
		MAIL_TEST_KIND,
		async (emit) => {
			emit(m.mail_test_sending({ from, to }));
			const r = await via.call('mail.test', { from, to, subject, text }, { timeoutMs: TEST_MS });
			if (r.reply) emit(r.relay ? `${r.relay}: ${r.reply}` : r.reply);
			if (r.status !== 'sent') throw new Error(texts[portClosed(r) ? 'closed' : r.status]());
			emit(m.mail_test_sent());
			return { ok: true };
		},
		{ exclusive: true }
	);
}
