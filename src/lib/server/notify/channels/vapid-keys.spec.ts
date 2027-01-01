// regression: the push library was loaded with the panel for the one key pair it makes
import { describe, expect, it } from 'vitest';
import { generateRequestDetails } from 'web-push';

import { testDb } from '#lib/server/db/db-testing.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { newVapidKeys, PushKeysUnreadable, replaceVapidKeys, vapidKeys } from './webpush.js';

describe('the key pair the panel signs its pushes with', () => {
	it('is one the push library and the browsers take', () => {
		for (let i = 0; i < 40; i++) {
			const keys = newVapidKeys();
			expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65);
			expect(Buffer.from(keys.publicKey, 'base64url')[0]).toBe(4);
			expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32);
			expect(keys.publicKey + keys.privateKey).not.toMatch(/[+/=]/);
		}
		const keys = newVapidKeys();
		const browser = newVapidKeys();
		const request = generateRequestDetails(
			{
				endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
				keys: { p256dh: browser.publicKey, auth: Buffer.alloc(16, 7).toString('base64url') }
			},
			'{"title":"x"}',
			{ vapidDetails: { subject: 'mailto:a@example.com', ...keys } }
		);
		expect(String(request.headers.Authorization)).toContain(keys.publicKey);
	});

	// regression: keys that did not read were replaced without a word, and no browser got anything
	it('is kept when it does not read, until new keys are asked for', () => {
		const db = testDb();
		const made = vapidKeys(db);
		expect(vapidKeys(db)).toEqual(made);
		for (const broken of ['not encrypted', encryptSecret('{"publicKey":"x"}')]) {
			setSetting('vapid_keys_enc', broken, db);
			expect(() => vapidKeys(db)).toThrow(PushKeysUnreadable);
			expect(getSetting('vapid_keys_enc', db)).toBe(broken);
		}
		const fresh = replaceVapidKeys(db);
		expect(fresh).not.toEqual(made);
		expect(vapidKeys(db)).toEqual(fresh);
	});
});
