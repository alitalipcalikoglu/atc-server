import { describe, expect, it } from 'vitest';
import { EVENT_KINDS, SEVERITIES } from '#lib/shared/notify.js';
import {
	ALL_FIELD_NAMES,
	channelFields,
	deliveryState,
	endpointHost,
	kindsValue,
	parseKinds,
	sameKey,
	secretFields,
	severityTone,
	SEVERITIES_DESC,
	shortUserAgent,
	urlBase64ToBytes
} from './notifications.js';

describe('notification helpers', () => {
	it('lists the form fields of every channel kind and marks the secrets', () => {
		expect(channelFields('smtp').map((f) => f.name)).toEqual([
			'host',
			'port',
			'secure',
			'user',
			'password',
			'from',
			'to',
			'allowPlaintext'
		]);
		expect(secretFields('smtp')).toEqual(['password']);
		expect(secretFields('ntfy')).toEqual(['topic', 'token']);
		expect(channelFields('webpush')).toEqual([]);
		expect(ALL_FIELD_NAMES).toContain('botToken');
		expect(new Set(ALL_FIELD_NAMES).size).toBe(ALL_FIELD_NAMES.length);
	});

	it('orders severities and maps them to tones', () => {
		expect(SEVERITIES_DESC).toEqual([...SEVERITIES].reverse());
		expect(severityTone('critical')).toBe('err');
		expect(severityTone('warning')).toBe('warn');
		expect(severityTone('info')).toBe('info');
	});

	it('shortens push endpoints and user agents', () => {
		expect(endpointHost('https://fcm.googleapis.com/fcm/send/abc')).toBe('fcm.googleapis.com');
		expect(endpointHost('not a url')).toBe('not a url');
		expect(endpointHost('x'.repeat(60))).toHaveLength(40);
		expect(
			shortUserAgent(
				'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
			)
		).toBe('Chrome · Linux');
		expect(shortUserAgent('Mozilla/5.0 (Windows NT 10.0) Firefox/120.0')).toBe('Firefox · Windows');
		expect(shortUserAgent('curl/8')).toBe('curl/8');
	});

	it('classifies the delivery state of a channel', () => {
		const base = { pending: 0, dead: 0, lastError: null, lastOkAt: null };
		expect(deliveryState(base)).toBe('idle');
		expect(deliveryState({ ...base, lastOkAt: 'x' })).toBe('ok');
		expect(deliveryState({ ...base, lastOkAt: 'x', lastError: 'boom' })).toBe('error');
		expect(deliveryState({ ...base, pending: 2, lastError: 'boom' })).toBe('pending');
		expect(deliveryState({ ...base, pending: 2, dead: 1 })).toBe('dead');
	});

	it('serialises and parses the event kind selection', () => {
		expect(kindsValue(true, ['disk.high'])).toBe('*');
		expect(kindsValue(false, ['disk.high', 'cpu.high'])).toBe('disk.high,cpu.high');
		expect(parseKinds('*', EVENT_KINDS)).toEqual(['*']);
		expect(parseKinds('disk.high, cpu.high,disk.high', EVENT_KINDS)).toEqual([
			'disk.high',
			'cpu.high'
		]);
		expect(parseKinds('', EVENT_KINDS)).toBeNull();
		expect(parseKinds('disk.high,nope', EVENT_KINDS)).toBeNull();
	});

	it('decodes a base64url VAPID key', () => {
		expect([...urlBase64ToBytes('AQID')]).toEqual([1, 2, 3]);
		expect([...urlBase64ToBytes('-_8')]).toEqual([251, 255]);
	});
});

describe('push subscription key', () => {
	it('tells a subscription made with the panel key from one made with another', () => {
		const key = new Uint8Array([4, 1, 2, 3]);
		expect(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key)).toBe(true);
		expect(sameKey(new Uint8Array([4, 1, 2, 9]).buffer, key)).toBe(false);
		expect(sameKey(new Uint8Array([4, 1, 2]).buffer, key)).toBe(false);
		expect(sameKey(null, key)).toBe(false);
	});
});
