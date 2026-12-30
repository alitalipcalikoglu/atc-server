import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDb } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { SERVERS_MAX } from '#lib/servers.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import { say } from '#lib/server/notify/text.js';
import { openEvents } from './servers-testing.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as unknown[][]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (...said: unknown[]) => state.audits.push(said)
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<Record<string, unknown>>()),
	getDb: () => state.db
}));
import { askServer, ServerProblem, type Answer } from './ask.js';
import { alertsOut, figuresOut, ownAlerts, ownFigures } from './figures.js';
import { originOf, serverRemoveAction, serverSaveAction } from './server-actions.js';
import {
	addServer,
	changeServer,
	checkServer,
	getServer,
	listServers,
	serverViews,
	setupTokenOf,
	watchServers
} from './servers.js';

const KEY = 'atc_abcdefghijklmnopqrstuvwxyz0123456789';
const figures = {
	id: 'feedfacefeedface',
	version: '9.9.9',
	hostname: 'web-2',
	at: null,
	uptimeSec: 60,
	cores: 2,
	cpuPct: 12,
	memory: { totalBytes: 100, usedBytes: 40 },
	disk: { totalBytes: 100, usedBytes: 50 },
	load: null,
	openAlerts: 1,
	panelUpdate: null,
	needsSetup: false
};
const answer: Answer = {
	figures,
	alerts: [{ title: 'Disk 93%', severity: 'warning', since: '2026-12-27T10:00:00.000Z' }]
};
const add = () => addServer({ name: 'Web 2', url: 'https://web2.example.com', key: KEY }, answer);
const down = () => Promise.reject(new ServerProblem('down', 'ECONNREFUSED'));
const refused = () => Promise.reject(new ServerProblem('refused', 'no'));

beforeEach(() => {
	state.db = testDb();
	state.audits.length = 0;
});

/** A panel of another server, as its REST API answers. */
async function withPanel(
	reply: (path: string, key: string) => { status: number; body: unknown },
	work: (url: string) => Promise<void>
): Promise<void> {
	const server = createServer((req, res) => {
		const { status, body } = reply(req.url ?? '', req.headers.authorization ?? '');
		res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	try {
		await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
	} finally {
		server.close();
	}
}
const panel = (path: string) => ({
	status: 200,
	body: path.endsWith('/server') ? figures : answer.alerts
});

const event = (fields: Record<string, string>) =>
	({
		locals: { user: { username: 'admin' } },
		request: new Request('http://x/', { method: 'POST', body: new URLSearchParams(fields) }),
		getClientAddress: () => '127.0.0.1'
	}) as unknown as RequestEvent;

describe('what one panel says to another', () => {
	it('answers in the form the other one reads', async () => {
		expect(figuresOut.parse(await ownFigures())).toMatchObject({ openAlerts: 0 });
		expect(alertsOut.parse(ownAlerts())).toEqual([]);
	});

	// regression: the address of an alert, with the key in it, was shown to an account that may only look
	it('keeps the words of an alert from an account that may only look', async () => {
		const at = '2026-12-29T10:00:00.000Z';
		const url = 'https://shop.test/health?key=gizli';
		const text = JSON.stringify({ title: say('site_down', { name: url }), body: '' });
		state
			.db!.insert(notificationEvent)
			.values({
				kind: 'uptime.down',
				key: 'shop',
				severity: 'critical',
				title: `${url} yanıt vermiyor`,
				body: '',
				text,
				state: 'firing',
				firedAt: at
			})
			.run();
		const row = add();
		await watchServers({ ask: () => Promise.resolve(answer) });
		expect(getServer(row.id)?.state).toBe('up');
		const words = async (full: boolean) => JSON.stringify(await serverViews(full));
		expect(await words(true)).toContain('gizli');
		expect(await words(true)).toContain('Disk 93%');
		const shown = await words(false);
		expect(shown).toContain('shop.test');
		expect(shown).not.toContain('gizli');
		expect(shown).not.toContain('Disk 93%');
	});

	it('is asked with the key and read by schema', async () => {
		const keys = new Set<string>();
		await withPanel(
			(path, key) => (keys.add(key), panel(path)),
			async (url) => expect(await askServer(url, KEY)).toEqual(answer)
		);
		expect([...keys]).toEqual([`Bearer ${KEY}`]);
	});

	it.each([
		[401, {}, 'refused', 'server_key_unknown'],
		[403, {}, 'refused', 'server_key_narrow'],
		[404, {}, 'down', 'server_no_panel'],
		[200, { version: '1.75.0', hostname: 'old' }, 'down', 'server_too_old']
	])('says why there is no answer: %s', async (status, body, kind, id) => {
		await withPanel(
			() => ({ status, body }),
			async (url) =>
				expect(await askServer(url, KEY).catch((e: unknown) => e)).toMatchObject({
					kind,
					reason: { id }
				})
		);
	});
});

describe('watching', () => {
	it('tells after three missed answers, once, and when it is back', async () => {
		const row = add();
		const states = [];
		for (let i = 0; i < 4; i++) {
			await watchServers({ ask: down });
			states.push([getServer(row.id)?.state, openEvents(state.db!).length]);
		}
		expect(states).toEqual([
			['up', 0],
			['up', 0],
			['down', 1],
			['down', 1]
		]);
		// the last figures stay to be looked at
		expect((await serverViews())[1]).toMatchObject({ state: 'down', figures: { cores: 2 } });
		await watchServers({ ask: () => Promise.resolve(answer) });
		expect(getServer(row.id)).toMatchObject({ state: 'up', failures: 0, lastError: null });
		expect(openEvents(state.db!)).toEqual([]);
	});

	// regression: one missed answer, or figures of an hour ago, still read "running"
	it('does not claim that a server runs which it cannot confirm now', async () => {
		const row = add();
		expect((await serverViews())[1]).toMatchObject({ state: 'up', unsure: false });
		await watchServers({ ask: down });
		expect((await serverViews())[1]).toMatchObject({ state: 'up', unsure: true });
		await watchServers({ ask: () => Promise.resolve(answer) });
		expect((await serverViews())[1].unsure).toBe(false);
		state
			.db!.$client.prepare('update remote_server set last_at = ? where id = ?')
			.run(new Date(Date.now() - 6 * 60_000).toISOString(), row.id);
		expect((await serverViews())[1].unsure).toBe(true);
	});

	// regression: the state was stored, the alert was not, and the next look found no change to tell
	it('stores a change only together with its alert', async () => {
		const row = add();
		state.db!.$client.exec(
			"create trigger full before insert on notification_event begin select raise(abort, 'disk full'); end"
		);
		await watchServers({ ask: refused }).catch(() => undefined);
		expect(getServer(row.id)?.state).toBe('up');
		state.db!.$client.exec('drop trigger full');
		await watchServers({ ask: refused });
		expect(getServer(row.id)?.state).toBe('refused');
		expect(openEvents(state.db!)).toHaveLength(1);
	});

	it('tells at once that a key is no longer accepted', async () => {
		const row = add();
		await watchServers({ ask: refused });
		expect(getServer(row.id)?.state).toBe('refused');
		expect(openEvents(state.db!)).toHaveLength(1);
	});

	it('blames no server while this one finds no name', async () => {
		const row = add();
		for (let i = 0; i < 5; i++)
			await watchServers({ ask: () => Promise.reject(new ServerProblem('unmeasured', 'dns')) });
		expect(getServer(row.id)).toMatchObject({ state: 'up', failures: 0 });
	});

	it('writes down no answer of an address it no longer has', async () => {
		const row = add();
		await checkServer(row, {
			ask: () => {
				state
					.db!.$client.prepare('update remote_server set url = ?')
					.run('https://new.example.com');
				return refused();
			}
		});
		expect(getServer(row.id)?.state).toBe('up');
	});

	// regression: the figures of a rebuilt server, or of another one behind the address, were taken
	// for those of the server in the list
	it('tells when another machine answers, keeps the old figures, and takes it back', async () => {
		const row = addServer(
			{ name: 'Web 2', url: 'https://web2.example.com', key: KEY, setupToken: 'secret' },
			{ ...answer, figures: { ...figures, needsSetup: true } }
		);
		const other = { ...answer, figures: { ...figures, id: 'other', cores: 64, needsSetup: true } };
		await watchServers({ ask: () => Promise.resolve(other) });
		expect((await serverViews())[1]).toMatchObject({
			state: 'changed',
			figures: { cores: 2 },
			firstAccount: false,
			lastError: expect.stringContaining('web-2') as string
		});
		expect(setupTokenOf(getServer(row.id)!)).toBeNull();
		expect(openEvents(state.db!)).toHaveLength(1);
		// regression: the other machine refused the key, or went quiet, and the setup key was free again
		for (const kind of ['refused', 'down', 'down', 'down'] as const) {
			await watchServers({ ask: () => Promise.reject(new ServerProblem(kind, 'no')) });
			expect(setupTokenOf(getServer(row.id)!)).toBeNull();
			expect((await serverViews())[1].firstAccount).toBe(false);
		}
		await watchServers({
			ask: () => Promise.resolve({ ...answer, figures: { ...figures, needsSetup: true } })
		});
		expect(getServer(row.id)?.state).toBe('up');
		expect(setupTokenOf(getServer(row.id)!)).toBe('secret');
		expect(openEvents(state.db!)).toEqual([]);
	});

	it('closes the alert of a server that is taken off the list', async () => {
		const row = add();
		await watchServers({ ask: refused });
		expect(await serverRemoveAction(event({ id: row.id }))).toMatchObject({ ok: true });
		expect([listServers(), openEvents(state.db!)]).toEqual([[], []]);
	});
});

describe('adding and changing', () => {
	const save = (fields: Record<string, string>) => serverSaveAction(event(fields));

	it('saves a server that answered, with its key encrypted', async () => {
		await withPanel(panel, async (url) => {
			expect(await save({ name: 'A', url: `${url}/login`, key: KEY })).toMatchObject({
				fieldErrors: { url: expect.stringMatching(/şifresiz/) as string }
			});
			expect(await save({ name: 'A', url: `${url}/login`, key: KEY, insecure: '1' })).toMatchObject(
				{ ok: true }
			);
			expect(listServers()[0]).toMatchObject({ url, state: 'up' });
			expect(JSON.stringify([listServers(), state.audits])).not.toContain(KEY);
			// the same machine under another name
			expect(await save({ name: 'B', url, key: KEY, insecure: '1' })).toMatchObject({
				fieldErrors: { url: expect.stringContaining('A') as string }
			});
		});
	});

	it('sends the stored key to no other address', async () => {
		const row = add();
		await withPanel(panel, async (url) => {
			expect(await save({ id: row.id, name: 'A', url, insecure: '1' })).toMatchObject({
				fieldErrors: { key: expect.any(String) as string }
			});
			expect(await save({ id: row.id, name: 'A', url, key: KEY, insecure: '1' })).toMatchObject({
				ok: true
			});
			expect(await save({ id: row.id, name: 'C', url, insecure: '1' })).toMatchObject({ ok: true });
		});
		expect(listServers()).toMatchObject([{ name: 'C' }]);
	});

	// regression: the key of the first account of one server was offered for the next one
	it('keeps nothing of the former server when it becomes another one', () => {
		const fresh = { ...answer, figures: { ...figures, needsSetup: true } };
		const row = addServer({ name: 'A', url: 'https://a.test', key: KEY, setupToken: 's' }, fresh);
		changeServer(row, { name: 'B', url: 'https://b.test', key: KEY }, fresh);
		expect(setupTokenOf(getServer(row.id)!)).toBe('s');
		const next = { ...fresh, figures: { ...fresh.figures, id: 'next' } };
		changeServer(row, { name: 'B', url: 'https://b.test', key: KEY }, next);
		expect(getServer(row.id)).toMatchObject({ machine: 'next', setupSecret: null, state: 'up' });
	});

	it('asks for a key again when another machine answers at the same address', async () => {
		await withPanel(panel, async (url) => {
			const row = addServer(
				{ name: 'A', url, key: KEY },
				{ ...answer, figures: { ...figures, id: 'former' } }
			);
			const fields = { id: row.id, name: 'A', url, insecure: '1' };
			expect(await save(fields)).toMatchObject({
				fieldErrors: { key: expect.stringMatching(/başka bir sunucu/) as string }
			});
			expect(getServer(row.id)?.machine).toBe('former');
			expect(await save({ ...fields, key: KEY })).toMatchObject({ ok: true });
			expect(getServer(row.id)?.machine).toBe(figures.id);
		});
	});

	// regression: the limit and the identity were looked at before the question went out, so two forms
	// sent together both passed
	it('takes one of two forms sent together, and no server past the limit', async () => {
		await withPanel(panel, async (url) => {
			const both = await Promise.all(
				['A', 'B'].map((name) => save({ name, url, key: KEY, insecure: '1' }))
			);
			expect(both.map((o) => o.ok).sort()).toEqual([false, true]);
		});
		expect(listServers()).toHaveLength(1);
		const one = (i: number) =>
			addServer(
				{ name: `S${i}`, url: 'https://s.test', key: KEY },
				{ ...answer, figures: { ...figures, id: `m${i}` } }
			);
		for (let i = 1; i < SERVERS_MAX; i++) one(i);
		expect(() => one(SERVERS_MAX)).toThrow(String(SERVERS_MAX));
		expect(listServers()).toHaveLength(SERVERS_MAX);
	});

	it('refuses its own address and saves nothing that does not answer', async () => {
		const own = await ownFigures();
		await withPanel(
			(path) => ({ status: 200, body: path.endsWith('/server') ? own : [] }),
			async (url) =>
				expect(await save({ name: 'Me', url, key: KEY, insecure: '1' })).toMatchObject({
					fieldErrors: { url: expect.stringMatching(/kendisi/) as string }
				})
		);
		expect(
			await save({ name: 'X', url: 'http://127.0.0.1:1', key: KEY, insecure: '1' })
		).toMatchObject({ ok: false, fieldErrors: { url: expect.any(String) as string } });
		expect(listServers()).toEqual([]);
	});

	it('takes the origin of an address and nothing that is none', () => {
		expect(originOf('panel.example.com/login?x=1')?.origin).toBe('https://panel.example.com');
		expect(originOf('http://10.0.0.2:8080/')?.origin).toBe('http://10.0.0.2:8080');
		for (const bad of ['ftp://a.b', 'https://u:p@a.b', 'https://', 'javascript:void 0'])
			expect(originOf(bad), bad).toBeNull();
	});
});
