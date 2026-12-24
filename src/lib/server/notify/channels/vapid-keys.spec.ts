// audit 2026-12-23: the push library was loaded with the panel for the one key pair it makes
import { describe, expect, it, vi } from 'vitest';
import { generateRequestDetails } from 'web-push';

vi.mock('#lib/server/db/index.js', () => ({ getDb: () => ({}) }));
const { newVapidKeys } = await import('./webpush.js');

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
});
