import { describe, expect, it, vi } from 'vitest';
import {
	outcomeIn,
	queueReader,
	readQueue,
	realSender,
	sendTest,
	testMessage,
	testWait
} from './mail-queue.ts';

const MAIL = { from: 'a@example.test', to: 'b@other.test', subject: 'Deneme ğ', text: 'İyi' };
const at = '2026-12-26T00:22:45.171820+03:00 mail postfix';
const idLine = (id: string, mid: string) =>
	`${at}/pickup-cleanup/cleanup[1]: ${id}: message-id=<${mid}>`;

const parseQueue = (out: string, now?: number) => {
	const queue = queueReader(now);
	out.split('\n').forEach(queue.line);
	return queue.end();
};

describe('the queue', () => {
	// regression: the whole answer was taken at once: past some 20 000 mails it was "too much output"
	it('is counted whole and shows the newest, however long it is', async () => {
		const line = (n: number) =>
			JSON.stringify({
				queue_name: 'deferred',
				queue_id: `Q${n}`,
				arrival_time: 1_700_000_000 + ((n * 7919) % 30_000),
				message_size: 900,
				sender: 'ali@example.test',
				recipients: [{ address: `b${n}@other.test`, delay_reason: 'later '.repeat(60) }]
			});
		const signal = new AbortController().signal;
		const q = await readQueue('id', signal, (_cmd, args, o) => {
			expect(args).toEqual(['exec', 'id', 'postqueue', '-j']);
			for (let n = 0; n < 30_000; n++) o.onLine(line(n));
			// one mail with so many recipients that its line was cut still counts
			o.onLine(`${line(1).slice(0, 300)}`);
			return Promise.resolve(0);
		});
		expect([q.total, q.stuck, q.messages.length]).toEqual([30_001, 30_001, 100]);
		const newest = Date.parse(q.messages[0]!.arrivedAt) / 1000;
		expect(newest).toBe(1_700_029_999);
		expect(Date.parse(q.messages[99]!.arrivedAt) / 1000).toBe(newest - 99);
		await expect(
			readQueue('id', signal, (_cmd, _args, o) => {
				o.onError?.('postqueue: fatal: mail system is down');
				return Promise.resolve(69);
			})
		).rejects.toThrow('mail system is down');
	});

	it('is read newest first, with the reason of each recipient and the sender a mail had', () => {
		const raw = (id: string, time: number, reason?: string) =>
			JSON.stringify({
				queue_name: 'deferred',
				queue_id: id,
				arrival_time: time,
				message_size: 306,
				sender: 'SRS0=YMQg=KM=else.test=ali=x@example.test',
				recipients: [{ address: 'b@other.test', ...(reason && { delay_reason: reason }) }]
			});
		const q = parseQueue(`${raw('AAAAA1', 1000)}\n${raw('BBBBB2', 2000, 'connect: timed out')}\n`);
		expect(q.total).toBe(2);
		expect(q.messages[0]).toEqual({
			id: 'BBBBB2',
			arrivedAt: '1970-01-01T00:33:20.000Z',
			size: 306,
			sender: 'ali=x@else.test',
			recipients: [{ address: 'b@other.test', reason: 'connect: timed out' }]
		});
		expect(q.messages[1]?.recipients[0]?.reason).toBeNull();
		expect(parseQueue('')).toEqual({ total: 0, stuck: 0, messages: [] });
		const hours = (n: number) => 2000 * 1000 + n * 3_600_000;
		expect(parseQueue(raw('BBBBB2', 2000), hours(3)).stuck).toBe(0);
		expect(parseQueue(raw('BBBBB2', 2000), hours(5)).stuck).toBe(1);
		expect(realSender('plain@example.test')).toBe('plain@example.test');
	});
});

describe('the test mail', () => {
	it('carries its texts encoded, so they cannot add a header', () => {
		const text = testMessage({ ...MAIL, subject: 'x\nBcc: c@evil.test' }, 'id@example.test');
		expect(text).not.toContain('Bcc');
		const [head, body] = text.split('\n\n');
		expect(head).toContain('From: <a@example.test>');
		expect(Buffer.from(testMessage(MAIL, 'x').split('\n\n')[1]!, 'base64').toString()).toBe('İyi');
		expect(body?.length).toBeGreaterThan(0);
	});

	it('is told by its own lines of the log', () => {
		const line = (id: string, rest: string) => `${at}/smtp[2]: ${id}: to=<b@other.test>, ${rest}`;
		const log = [
			idLine('OTHER1', 'other@example.test'),
			line('OTHER1', 'relay=x[1.1.1.1]:25, delay=1, dsn=2.0.0, status=sent (250 not ours)'),
			idLine('MINE12', 'mine@example.test')
		];
		expect(outcomeIn(log.join('\n'), 'mine@example.test')).toBeNull();
		log.push(
			line(
				'MINE12',
				'relay=none, delay=30, dsn=4.4.1, status=deferred (connect to mx.other.test[1.2.3.4]:25: Connection timed out)'
			)
		);
		expect(outcomeIn(log.join('\n'), 'mine@example.test')).toEqual({
			status: 'deferred',
			relay: null,
			reply: 'connect to mx.other.test[1.2.3.4]:25: Connection timed out'
		});
		log.push(
			line(
				'MINE12',
				'relay=mx.other.test[1.2.3.4]:25, delay=1, dsn=2.0.0, status=sent (250 2.0.0 OK (queued))'
			)
		);
		expect(outcomeIn(log.join('\n'), 'mine@example.test')).toEqual({
			status: 'sent',
			relay: 'mx.other.test[1.2.3.4]:25',
			reply: '250 2.0.0 OK (queued)'
		});
	});

	it('waits for the answer, and says so when none came', async () => {
		Object.assign(testWait, { ms: 5000, everyMs: 5 });
		let sent = '';
		const run = vi.fn((args: string[], input?: string) => {
			if (args[0] === 'sendmail') sent = /Message-ID: <(.+)>/.exec(input!)![1]!;
			return Promise.resolve(
				run.mock.calls.length > 3
					? `${idLine('MINE12', sent)}\n${at}/smtp[2]: MINE12: to=<b@other.test>, relay=r, dsn=2, status=sent (ok)`
					: ''
			);
		});
		expect(await sendTest(MAIL, run)).toMatchObject({ status: 'sent', reply: 'ok' });
		expect(run.mock.calls[0]?.[0]).toEqual(['sendmail', '-i', '-f', MAIL.from, '--', MAIL.to]);
		testWait.ms = 30;
		expect(await sendTest(MAIL, () => Promise.resolve(''))).toMatchObject({ status: 'waiting' });
	});
});
