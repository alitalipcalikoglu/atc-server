// The way out of the mail server: what waits to go out, and one mail to try the way.
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { fake } from '#lib/server/fake.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import type { MailQueueView } from '#lib/mail.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';
import { besideMail } from './turn.js';
import { getMail } from './store.js';

const TEST_MS = 90_000;
const fakeQueue: MailQueueView = {
	total: 1,
	messages: [
		{
			id: '3CB96144A2E',
			arrivedAt: '2026-12-26T00:00:00.000Z',
			size: 306,
			sender: 'info@example.test',
			recipients: [{ address: 'b@other.test', reason: 'connect to mx.other.test: timed out' }]
		}
	]
};

export const mailQueue = (via: AgentLike = agent): Promise<MailQueueView> =>
	fake()
		? Promise.resolve(structuredClone(fakeQueue))
		: via.call('mail.queue', {}, { timeoutMs: 45_000 });

export async function actOnQueue(
	action: 'flush' | 'delete',
	id: string | null,
	via: AgentLike = agent
): Promise<void> {
	if (fake()) {
		if (action === 'delete') Object.assign(fakeQueue, { total: 0, messages: [] });
	} else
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
		'mail.test',
		async (emit) => {
			emit(m.mail_test_sending({ from, to }));
			const r: OpResult<'mail.test'> = fake()
				? { status: 'sent', relay: 'mx.other.test', reply: '250 OK' }
				: await via.call('mail.test', { from, to, subject, text }, { timeoutMs: TEST_MS });
			if (r.reply) emit(r.relay ? `${r.relay}: ${r.reply}` : r.reply);
			if (r.status !== 'sent') throw new Error(texts[portClosed(r) ? 'closed' : r.status]());
			emit(m.mail_test_sent());
			return { ok: true };
		},
		{ exclusive: true }
	);
}
