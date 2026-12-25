import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
	MAIL_RECORDS,
	MAIL_SCORE_POINTS,
	type MailRecordState,
	type MailRecordView
} from '#lib/mail.js';
import { greets, listAnswer } from './measure.js';
import { judgeMail, scoreOf, type ScoreFacts } from './score.js';

const records = (
	states: Partial<Record<MailRecordView['id'], MailRecordState>> = {},
	policy = 'quarantine'
): MailRecordView[] =>
	MAIL_RECORDS.map((id) => ({
		id,
		type: 'TXT',
		name: id,
		value: id === 'dmarc' ? `v=DMARC1; p=${policy}; rua=mailto:a@x.test` : '',
		state: states[id] ?? 'ok',
		found: []
	}));
const facts = (more: Partial<ScoreFacts> = {}): ScoreFacts => ({
	hostname: 'mail.x.test',
	relay: false,
	reverse: ['Mail.X.test.'],
	port25: true,
	cert: { source: 'authority', notAfter: '2027-03-01T00:00:00.000Z' },
	lists: [{ list: 'SpamCop', state: 'clean' }],
	domains: [{ domain: 'x.test', records: records() }],
	now: Date.parse('2026-12-26T00:00:00.000Z'),
	...more
});
const judged = (more: Partial<ScoreFacts>) => {
	const checks = judgeMail(facts(more));
	return { score: scoreOf(checks), at: (id: string) => checks.find((c) => c.id === id)! };
};

describe('the delivery score', () => {
	it('is 100 when everything is right, and every check has its points', () => {
		expect(judged({}).score).toBe(100);
		expect(
			judgeMail(facts())
				.map((c) => c.id)
				.sort()
		).toEqual(Object.keys(MAIL_SCORE_POINTS).sort());
	});
	it('names what is wrong and takes its points', () => {
		const r = judged({
			reverse: ['host.provider.test'],
			port25: false,
			cert: { source: 'self', notAfter: '2030-01-01T00:00:00.000Z' },
			lists: [
				{ list: 'SpamCop', state: 'listed' },
				{ list: 'PSBL', state: 'clean' }
			]
		});
		expect(r.at('reverse')).toMatchObject({ state: 'bad', found: ['host.provider.test'] });
		expect(r.at('lists')).toMatchObject({ state: 'bad', found: ['SpamCop'] });
		expect(r.score).toBe(50);
	});
	it('counts a certificate that ran out as none', () => {
		const cert = { source: 'authority' as const, notAfter: '2026-12-25T00:00:00.000Z' };
		expect(judged({ cert }).at('cert').state).toBe('bad');
	});
	it('judges a domain by itself: one without its records is named', () => {
		const r = judged({
			domains: [
				{ domain: 'x.test', records: records() },
				{ domain: 'y.test', records: records({ dkim: 'missing', tlsRpt: 'missing' }) }
			]
		});
		expect(r.at('dkim')).toMatchObject({ state: 'bad', found: ['y.test'] });
		expect(r.score).toBe(85);
	});
	it('gives half for a DMARC rule that only watches', () => {
		const r = judged({ domains: [{ domain: 'x.test', records: records({}, 'none') }] });
		expect(r.at('dmarc')).toMatchObject({ state: 'part', found: ['x.test'] });
		expect(r.score).toBe(95);
	});
	it('gives no points for what nobody answered, and does not call it wrong', () => {
		const r = judged({
			reverse: null,
			port25: null,
			lists: [{ list: 'Spamhaus', state: 'unasked' }],
			domains: [{ domain: 'x.test', records: records({ spf: 'unknown' }) }]
		});
		for (const id of ['reverse', 'port25', 'lists', 'spf']) expect(r.at(id).state).toBe('unknown');
		expect(r.score).toBe(50);
	});
	it('leaves the address and the port to the sending service', () => {
		const r = judged({ relay: true, reverse: null, port25: null, lists: [] });
		for (const id of ['reverse', 'port25', 'lists']) expect(r.at(id).state).toBe('relay');
		expect(r.score).toBe(100);
	});
	it('takes an alias for a policy kept elsewhere, not for a key', () => {
		const at = judged({
			domains: [{ domain: 'x.test', records: records({ dmarc: 'alias', dkim: 'alias' }) }]
		}).at;
		expect(at('dmarc').state).toBe('ok');
		expect(at('dkim').state).toBe('bad');
	});
});

describe('a blocklist', () => {
	it('that refuses the name server is not a listing', () => {
		expect(listAnswer([])).toBe('clean');
		expect(listAnswer(['127.0.0.2'])).toBe('listed');
		// found on a live server: Spamhaus answers every address like this through a public resolver
		expect(listAnswer(['127.255.255.254'])).toBe('unasked');
		// a name server that answers unknown names with its own page
		expect(listAnswer(['203.0.113.80'])).toBe('unasked');
	});
});

describe('the way out', () => {
	let close = (): void => undefined;
	afterEach(() => close());
	const serve = async (greeting: string | null): Promise<number> => {
		const server = createServer((s) => {
			s.on('error', () => undefined);
			if (greeting) s.write(greeting);
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		close = () => void server.close();
		return (server.address() as AddressInfo).port;
	};
	it('is open when a mail server greets', async () => {
		expect(await greets('127.0.0.1', await serve('220 mx.test ESMTP\r\n'), 2000)).toBe(true);
	});
	it('is closed when something else answers or nothing does', async () => {
		expect(await greets('127.0.0.1', await serve('554 go away\r\n'), 2000)).toBe(false);
		close();
		expect(await greets('127.0.0.1', await serve(null), 100)).toBe(false);
	});
});
