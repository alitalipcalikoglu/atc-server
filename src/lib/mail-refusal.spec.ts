import { describe, expect, it } from 'vitest';
import { readRefusal } from './mail-refusal.js';

const of = (text: string) => readRefusal(text)?.code;

describe('readRefusal', () => {
	it('knows that Microsoft blocks a whole network, and names the address and the code', () => {
		const text =
			"mx.example.test[198.51.100.26]:25: host mx.example.test[198.51.100.26] said: 550 5.7.1 Unfortunately, messages from [203.0.113.34] weren't sent. Please contact your Internet service provider since part of their network is on our block list (S3150). You can also refer your provider to http://mail.live.com/mail/troubleshooting.aspx#errors. (in reply to MAIL FROM com";
		expect(readRefusal(text)).toEqual({
			code: 'microsoft',
			reply: '550 5.7.1 S3150',
			address: '203.0.113.34'
		});
	});

	it.each([
		['550 5.7.606 Access denied, banned sending IP [203.0.113.34]', 'microsoft365'],
		['550-5.7.25 The IP address sending this message does not have a PTR record setup', 'reverse'],
		['550-5.7.26 Your email has been blocked because the sender is unauthenticated.', 'auth'],
		['550 5.7.1 Unauthenticated email is not accepted due to domain DMARC policy', 'auth'],
		['554 5.7.1 Service unavailable; Client host blocked using zen.spamhaus.org', 'listed'],
		['550-5.1.1 The email account that you tried to reach does not exist.', 'user'],
		['550 5.1.1 <a@example.test>: Recipient address rejected: User unknown', 'user'],
		['452-4.2.2 The recipient inbox is out of storage space', 'full'],
		['421-4.7.28 Gmail has detected an unusual rate of unsolicited mail', 'rate'],
		['552 5.3.4 Message size exceeds fixed limit', 'size'],
		['450 4.2.0 <a@example.test>: Recipient address rejected: Greylisted', 'later'],
		['451 4.3.2 Please try again later', 'later'],
		['550-5.7.1 this message is likely unsolicited mail', 'spam'],
		['450 4.1.8 <a@example.test>: Sender address rejected: Domain not found', 'sender'],
		['550 Request refused', 'other']
	])('reads "%s" as %s', (reply, code) => {
		expect(of(`host mx.example.test[198.51.100.26] said: ${reply}`)).toBe(code);
	});

	it('reads what Postfix itself says when no server answered', () => {
		expect(of('connect to mx.example.test[198.51.100.26]:25: Connection timed out')).toBe('port25');
		expect(
			of('Host or domain name not found. Name service error for name=example.test type=MX')
		).toBe('domain');
		expect(of('SASL authentication failed; server smtp.example.test said: 535 5.7.8 Error')).toBe(
			'login'
		);
	});

	it('takes the name of the other server for no reason', () => {
		expect(of('host spam-filter.example.test[198.51.100.26] said: 550 Refused')).toBe('other');
		expect(
			readRefusal('host mx.example.test[198.51.100.26] said: 550 Refused')?.address
		).toBeNull();
	});

	it('says nothing of an empty reply', () => {
		expect(readRefusal('')).toBeNull();
		expect(readRefusal(null)).toBeNull();
	});
});
