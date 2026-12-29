import * as m from '#lib/paraglide/messages.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';

const state = vi.hoisted(() => ({ installed: [] as unknown[] }));
vi.mock('#lib/server/platform/audit.js', () => ({ audit: () => undefined }));
vi.mock('#lib/server/docker/docker-actions.js', () => ({
	statusFor: () => Promise.resolve({ running: true })
}));
vi.mock('./templates.js', async (orig) => ({
	...(await orig<typeof import('./templates.js')>()),
	findTemplate: (ref: string) =>
		ref === 'builtin:demo'
			? {
					source: 'builtin',
					sourceName: null,
					template: {
						id: 'demo',
						version: '1',
						compose: '',
						fields: [
							{ key: 'ADMIN_MAIL', type: 'email', required: true, generate: false },
							{ key: 'ADMIN_PASS', type: 'password', required: false, generate: true }
						]
					}
				}
			: undefined
}));
vi.mock('./store.js', async (orig) => ({
	...(await orig<typeof import('./store.js')>()),
	installTemplate: (input: unknown) => {
		state.installed.push(input);
		return Promise.resolve({
			job: { id: 'job-1' },
			stack: 'demo',
			notes: [],
			secrets: [],
			site: null
		});
	}
}));

const { storeInstallAction } = await import('./actions.js');

const post = (fields: Record<string, string>) =>
	storeInstallAction({
		request: new Request('https://panel.test/store?/install', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		url: new URL('https://panel.test/store?/install'),
		locals: { user: { username: 'admin' }, session: { sudoUntil: null }, apiKey: null },
		getClientAddress: () => '203.0.113.9'
	} as unknown as RequestEvent);

beforeEach(() => {
	state.installed = [];
});

// regression: the form was read field by field; one nobody knows was passed over in silence
describe('the form of a store installation', () => {
	// a password typed wrong once was the password of the app, and nobody knew it
	it('takes a password only when its repetition is the same', async () => {
		const form = { ref: 'builtin:demo', stack: 'demo', field_ADMIN_MAIL: 'a@example.test' };
		const typed = { ...form, field_ADMIN_PASS: 'uzunca-bir-parola' };
		for (const again of ['', 'uzunca-bir-parole'])
			expect(await post({ ...typed, confirm_ADMIN_PASS: again })).toMatchObject({
				ok: false,
				fieldErrors: { confirm_ADMIN_PASS: m.account_password_mismatch() }
			});
		expect(state.installed).toEqual([]);
		expect(await post({ ...typed, confirm_ADMIN_PASS: 'uzunca-bir-parola' })).toMatchObject({
			ok: true
		});
	});

	it('takes the fixed fields and the questions of its template', async () => {
		const out = await post({
			ref: 'builtin:demo',
			stack: 'demo',
			https: 'on',
			dns: '0',
			field_ADMIN_MAIL: 'a@example.test',
			field_ADMIN_PASS: ''
		});
		expect(out).toMatchObject({ ok: true, jobId: 'job-1' });
		expect(state.installed).toEqual([
			{
				ref: 'builtin:demo',
				stack: 'demo',
				domain: null,
				https: true,
				answers: { ADMIN_MAIL: 'a@example.test', ADMIN_PASS: '' },
				gate: false
			}
		]);
	});

	it('refuses a field it does not know, and one of another template', async () => {
		const extras: Record<string, string>[] = [
			{ surprise: '1' },
			{ field_OTHER: 'x' },
			{ https: 'yes' }
		];
		for (const extra of extras) {
			const out = await post({
				ref: 'builtin:demo',
				stack: 'demo',
				field_ADMIN_MAIL: 'a@example.test',
				...extra
			});
			expect(out, JSON.stringify(extra)).toMatchObject({ kind: 'storeInstall', ok: false });
		}
		expect(state.installed).toEqual([]);
	});

	it('still says in the words of the field what is wrong with an answer', async () => {
		const out = await post({ ref: 'builtin:demo', stack: 'Not A Name', field_ADMIN_MAIL: '' });
		expect(out).toMatchObject({ ok: false });
		const { fieldErrors } = out as { fieldErrors: Record<string, string> };
		expect(Object.keys(fieldErrors).sort()).toEqual(['field_ADMIN_MAIL', 'stack']);
		expect(await post({ ref: 'builtin:gone', stack: 'demo' })).toMatchObject({ ok: false });
	});
});
