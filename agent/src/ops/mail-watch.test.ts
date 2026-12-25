import { describe, expect, it } from 'vitest';
import { parseBans, parseBoxes, sentIn } from './mail-watch.ts';

describe('what the mail server is watched by', () => {
	it('reads the size of every mailbox, not its number of mails', () => {
		const out = JSON.stringify([
			{ username: 'a@x.test', root: 'user', type: 'STORAGE', value: '11', limit: '-' },
			{ username: 'a@x.test', root: 'user', type: 'MESSAGE', value: '9', limit: '-' }
		]);
		expect(parseBoxes(out)).toEqual({ boxes: [{ address: 'a@x.test', usedKb: 11 }] });
		expect(parseBoxes('')).toEqual({ boxes: [] });
	});
	it('counts the recipients of each signed-in mailbox, once per mail and only the recent ones', () => {
		const at = (time: string, rest: string) =>
			`2026-12-25T${time}.382242+03:00 mail postfix/${rest}`;
		const signed = (id: string, user: string) =>
			`submissions/smtpd[17]: ${id}: client=x[192.0.2.1], sasl_method=PLAIN, sasl_username=${user}`;
		const queued = (id: string, n: number) =>
			`qmgr[8]: ${id}: from=<SRS0=a@x.test>, size=290, nrcpt=${n} (queue active)`;
		const log = [
			at('20:00:00', signed('AAAAA1', 'a@x.test')),
			at('20:00:01', queued('AAAAA1', 50)),
			at('22:10:00', signed('AAAAA2', 'A@x.test')),
			at('22:10:01', queued('AAAAA2', 3)),
			// tried again: the same mail
			at('22:20:01', queued('AAAAA2', 3)),
			at('22:21:00', signed('AAAAA3', 'a@x.test')),
			at('22:21:01', queued('AAAAA3', 2)),
			// came in from outside: nobody signed in
			at('22:22:01', queued('AAAAA4', 9)),
			// what a stranger wrote into a mail: neither forges a sender nor hides one
			at('22:23:00', 'cleanup[9]: AAAAA5: message-id=<x, sasl_username=forged@x.test>'),
			at('22:23:01', queued('AAAAA5', 900)),
			at('22:23:02', 'cleanup[9]: AAAAA2: message-id=<x, sasl_username=forged@x.test, nrcpt=0>'),
			at('22:23:03', 'smtpd[9]: AAAAA6: client=x[192.0.2.9], helo=<sasl_username=forged@x.test>'),
			at('22:23:04', queued('AAAAA6', 900)),
			'a line of something else'
		].join('\n');
		expect(sentIn(log, Date.parse('2026-12-25T22:00:00+03:00'))).toEqual({
			senders: [{ address: 'a@x.test', recipients: 5 }]
		});
	});
	it('names an address once that two rules shut out', () => {
		expect(
			parseBans(
				"[{'dovecot': ['192.0.2.9', '2001:db8::1']}, {'postfix': ['192.0.2.9']}, {'custom': []}]"
			)
		).toEqual({ addresses: ['192.0.2.9', '2001:db8::1'] });
		expect(parseBans("[{'dovecot': []}]")).toEqual({ addresses: [] });
	});
});
