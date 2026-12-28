// regression: no test loaded this module; what its actions refuse, save and write to the
// audit log was only seen through the browser tests' stand-ins.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as { action: string; target: string; detail: unknown }[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target: string, detail: unknown) =>
		state.audits.push({ action, target, detail })
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import {
	monitorCreateAction,
	monitorDeleteAction,
	monitorSaveAction,
	monitorToggleAction,
	readerUptime,
	uptimeViews
} from './uptime-actions.js';
import { getCheck, listChecks } from '#lib/server/uptime/checks.js';
import * as m from '#lib/paraglide/messages.js';
import { testDb } from '#lib/server/db/db-testing.js';

const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/uptime'),
		request: new Request('http://x/uptime', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;

const settings = {
	name: '',
	interval: '5',
	downAfter: '2',
	timeout: '10',
	expectStatus: '',
	keyword: ''
};
const address = (url: string, more: Record<string, string> = {}) =>
	event({ kind: 'url', target: '', url, ...settings, ...more });

/** The id of the check an action made. */
const idOf = (r: object): string => String((r as Record<string, unknown>).id);

describe('uptime actions', () => {
	beforeEach(() => {
		const db = testDb();
		state.db = db;
		state.audits.length = 0;
	});

	it('adds a check of an address and writes who did', async () => {
		const r = await monitorCreateAction(address('https://example.com/health'));
		expect(r).toMatchObject({ kind: 'monitorCreate', ok: true });
		const id = idOf(r);
		expect(getCheck(id)).toMatchObject({ targetKind: 'url', url: 'https://example.com/health' });
		expect(state.audits).toEqual([
			{
				action: 'uptime.create',
				target: id,
				detail: { kind: 'url', target: '', url: 'https://example.com/health' }
			}
		]);
		expect(uptimeViews()).toMatchObject([{ id, kind: 'url', target: null, enabled: true }]);
	});

	it('refuses fields outside their lists, each named, and saves nothing', async () => {
		const r = await monitorCreateAction(
			address('https://example.com/', { interval: '7', timeout: '900', expectStatus: '99' })
		);
		expect(r).toMatchObject({ ok: false, error: m.uptime_error_invalid() });
		expect(Object.keys((r as { fieldErrors: object }).fieldErrors).sort()).toEqual([
			'expectStatus',
			'interval',
			'timeout'
		]);
		expect(listChecks()).toEqual([]);
		expect(state.audits).toEqual([]);
	});

	it('refuses an address without one, one that is no address, and a site that is not there', async () => {
		for (const url of ['', 'not an address', 'ftp://example.com/'])
			expect(await monitorCreateAction(address(url))).toMatchObject({
				ok: false,
				fieldErrors: { url: m.uptime_error_url() }
			});
		expect(
			await monitorCreateAction(event({ kind: 'site', target: 'gone', url: '', ...settings }))
		).toMatchObject({ ok: false, fieldErrors: { target: m.uptime_error_target() } });
		expect(listChecks()).toEqual([]);
	});

	it('saves the settings of a check, and says so when it is gone', async () => {
		const made = { id: idOf(await monitorCreateAction(address('https://example.com/'))) };
		state.audits.length = 0;
		const saved = await monitorSaveAction(
			event({
				id: made.id,
				url: 'https://example.com/ready',
				...settings,
				interval: '15',
				expectStatus: '204',
				keyword: ' hazır '
			})
		);
		expect(saved).toEqual({ kind: 'monitorSave', ok: true });
		expect(getCheck(made.id)).toMatchObject({
			url: 'https://example.com/ready',
			intervalMin: 15,
			expectStatus: 204,
			keyword: 'hazır'
		});
		expect(state.audits).toEqual([
			{
				action: 'uptime.save',
				target: made.id,
				detail: { url: 'https://example.com/ready', interval: 15 }
			}
		]);
		expect(
			await monitorSaveAction(event({ id: 'no-such', url: 'https://example.com/', ...settings }))
		).toEqual({ kind: 'monitorSave', ok: false, error: m.uptime_error_gone() });
	});

	it('switches a check off and on, removes it, and answers "gone" for one that is not there', async () => {
		const id = idOf(await monitorCreateAction(address('https://example.com/')));
		state.audits.length = 0;
		expect(await monitorToggleAction(event({ id, on: 'false' }))).toMatchObject({ on: false });
		expect(getCheck(id)?.enabled).toBe(false);
		expect(await monitorToggleAction(event({ id, on: 'true' }))).toMatchObject({ on: true });
		// a value that is neither is no switch
		expect(await monitorToggleAction(event({ id, on: 'maybe' }))).toMatchObject({ ok: false });
		expect(await monitorDeleteAction(event({ id }))).toMatchObject({ ok: true });
		expect(getCheck(id)).toBeUndefined();
		expect(await monitorDeleteAction(event({ id }))).toEqual({
			kind: 'monitorDelete',
			ok: false,
			error: m.uptime_error_gone()
		});
		expect(state.audits.map((a) => a.action)).toEqual([
			'uptime.disable',
			'uptime.enable',
			'uptime.delete'
		]);
	});

	it('refuses a field the form does not have', async () => {
		const r = await monitorCreateAction(address('https://example.com/', { admin: '1' }));
		expect(r).toMatchObject({ ok: false });
		expect(listChecks()).toEqual([]);
	});
});

// regression: the addresses of the form's list came whole with the page a read-only account opens
it('shows a read-only account no key that an address carries', () => {
	const url = 'http://127.0.0.1:4000/health?key=secret';
	const one = { id: 'a', name: 'Shop', url };
	const shown = readerUptime([{ url, name: url, keyword: 'secret' }], {
		unwatched: ['Blog'],
		sites: [one],
		apps: [one]
	});
	expect(JSON.stringify(shown)).not.toContain('secret');
	expect(shown.targets.unwatched).toEqual(['Blog']);
	expect(shown.checks[0].url).toBe('http://127.0.0.1:4000/health');
});
