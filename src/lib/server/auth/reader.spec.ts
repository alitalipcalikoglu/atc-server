// What a read-only account is told of a failure: that it was one, never the words of the program.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ACCESS } from '#lib/access.js';
import { eventText, say } from '#lib/server/notify/text.js';
import * as m from '#lib/paraglide/messages.js';
import { forReader } from './reader.js';

const as = (role: 'admin' | 'viewer') => ({ locals: { user: { role } } }) as never;
const RAW = 'fatal: https://user:token@git.test/a.git not found in /srv/apps/shop';

it('leaves out why something failed, wherever it stands in the data', async () => {
	const data = {
		name: 'shop',
		unread: RAW,
		recovery: { state: 'failed', error: RAW, first: false },
		releases: [
			{ id: 1, error: RAW, startedAt: '2026-12-28T10:00:00.000Z' },
			{ id: 2, error: null }
		],
		runs: Promise.resolve([{ snapshotsError: RAW, lastError: '' }])
	};
	expect(forReader(as('admin'), data)).toBe(data);
	const shown = forReader(as('viewer'), data);
	expect(shown).toMatchObject({
		name: 'shop',
		unread: m.reader_hidden(),
		recovery: { state: 'failed', error: m.reader_hidden(), first: false },
		releases: [
			{ id: 1, error: m.reader_hidden() },
			{ id: 2, error: null }
		]
	});
	expect(await shown.runs).toEqual([{ snapshotsError: m.reader_hidden(), lastError: '' }]);
	expect(JSON.stringify(shown)).not.toContain('token');
});

// regression: the list of processes gave such an account the password a database was started with
it('leaves out what programs were started with', () => {
	const args = '--requirepass hunter2';
	const processes = [{ pid: 7, command: 'valkey-server', args }];
	expect(forReader(as('viewer'), { processes })).toEqual({
		processes: [{ pid: 7, command: 'valkey-server', args: m.reader_hidden() }]
	});
});

it('is asked by every page that is open to such an account', () => {
	for (const [route, rule] of Object.entries(ACCESS)) {
		if (!route.startsWith('/(app)') || typeof rule !== 'object') continue;
		const file = new URL(`../../../routes${route}/+page.server.ts`, import.meta.url);
		const text = readFileSync(file, 'utf8');
		// no page of its own: the address opens a window, whose data an endpoint gives
		if (text.includes('=> toWindow(event, ')) continue;
		const load = /export const load[\s\S]*?\n};\n/.exec(text)?.[0] ?? '';
		const returns = load.match(/^\treturn /gm) ?? [];
		expect(returns.length, route).toBeGreaterThan(0);
		expect(load.match(/^\treturn forReader\(event, /gm), route).toHaveLength(returns.length);
	}
});

it('keeps the words of a failure out of the events too', () => {
	const row = (title: unknown, body: unknown) => ({
		title: 't',
		body: RAW,
		text: JSON.stringify({ title, body })
	});
	const site = row(
		say('site_down', { name: 'shop' }),
		say('reason_of', { subject: 'https://a.test/x?key=token', reason: RAW })
	);
	expect(eventText(site).body).toContain(RAW);
	const { title, body } = eventText(site, false);
	expect(title).toBe(m.event_site_down({ name: 'shop' }));
	expect(body).toContain('https://a.test/x');
	expect(body).not.toContain('token');
	expect(eventText(row('x', RAW), false).body).toBe(m.reader_hidden());
	expect(eventText({ title: 'x', body: RAW, text: null }, false).body).toBe(m.reader_hidden());
	expect(eventText({ title: 'x', body: '', text: null }, false).body).toBe('');
});
