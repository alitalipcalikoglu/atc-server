import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createRequire } from 'node:module';
import type { Database } from 'better-sqlite3';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { auditLog, job as jobTable } from '#lib/server/db/schema.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	call: vi.fn(),
	ask: vi.fn()
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call: state.call } }));
vi.mock('./ask.js', async (importActual) => ({
	...(await importActual<Record<string, unknown>>()),
	askServer: state.ask
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<Record<string, unknown>>()),
	getDb: () => state.db
}));
import { addPairKey, removePairKey } from '../../../../scripts/lib/pair-core.mjs';
import { authenticate } from '#lib/server/api/keys.js';
import { cancelJob, getJob, resetJobs, runningJob } from '#lib/server/platform/jobs.js';
import { jobsEnded } from '#lib/server/platform/jobs-testing.js';
import { ServerProblem } from './ask.js';
import { answerWait, installKind, keyName } from './install.js';
import { serverInstallAction, serverSetupKeyAction } from './install-actions.js';
import { checkServer, keyOf, listServers, serverViews } from './servers.js';

const HOST_KEY = `ssh-ed25519 ${'A'.repeat(68)}`;
const TOKEN = 'atc_abcdefghijklmnopqrstuvwxyz0123456789';
const SETUP = 'cd'.repeat(32);
const answer = (needsSetup: boolean) => ({
	figures: {
		id: 'feedfacefeedface',
		version: '9.9.9',
		hostname: 'web-2',
		at: null,
		uptimeSec: 60,
		cores: 2,
		cpuPct: 12,
		memory: null,
		disk: { totalBytes: 100, usedBytes: 50 },
		load: null,
		openAlerts: 0,
		panelUpdate: null,
		needsSetup
	},
	alerts: []
});
const event = (fields: Record<string, string>) => {
	const body = new FormData();
	for (const [k, v] of Object.entries(fields)) body.set(k, v);
	return {
		request: new Request('http://x/', { method: 'POST', body }),
		locals: { user: { id: 1, username: 'admin' } },
		getClientAddress: () => '203.0.113.5'
	} as unknown as RequestEvent;
};
const typed = {
	name: 'Web 2',
	host: 'web2.example.com',
	port: '22',
	user: 'root',
	login: 'password',
	password: 'S3cret-typed',
	domain: 'panel.example.com'
};
/** The server as the agent finds it. */
const there = { root: 'self', installed: null as string | null };
const called = () => state.call.mock.calls.map(([op]) => op as string);
async function install(fields: Record<string, string> = {}) {
	const out = await serverInstallAction(event({ ...typed, hostKey: HOST_KEY, ...fields }));
	expect(out).toMatchObject({ ok: true });
	await jobsEnded();
	return getJob((out as unknown as { jobId: string }).jobId)!;
}

beforeEach(() => {
	resetJobs();
	state.db = testDb();
	Object.assign(there, { root: 'self', installed: null });
	answerWait.ms = 1;
	state.ask.mockReset().mockResolvedValue(answer(true));
	state.call.mockReset().mockImplementation((op: string) => {
		if (op === 'remote.hostKeys')
			return Promise.resolve({ keys: [{ key: HOST_KEY, fingerprint: 'SHA256:x' }] });
		if (op === 'remote.check') return Promise.resolve({ os: 'Ubuntu', ...there });
		if (op === 'remote.pair')
			return Promise.resolve({ token: TOKEN, url: 'https://panel.example.com', setupToken: SETUP });
		return Promise.resolve({ ok: true });
	});
});

describe('installing the panel on another server', () => {
	it('shows the host key first and sends the login nowhere before it is confirmed', async () => {
		const out = await serverInstallAction(event(typed));
		expect(out).toMatchObject({ ok: true, hostKey: { fingerprint: 'SHA256:x' } });
		expect(state.call.mock.calls).toEqual([
			['remote.hostKeys', { host: typed.host, port: 22 }, expect.anything()]
		]);
	});

	it('installs, pairs and lists the server; the login and the keys are kept nowhere readable', async () => {
		const job = await install();
		expect(job).toMatchObject({ status: 'ok', result: { name: 'Web 2' } });
		expect(called()).toEqual(['remote.check', 'remote.install', 'remote.pair']);
		expect(listServers()).toMatchObject([{ name: 'Web 2', url: 'https://panel.example.com' }]);
		const kept = JSON.stringify([
			job,
			listServers(),
			state.db!.select().from(auditLog).all(),
			state.db!.select().from(jobTable).all()
		]);
		for (const secret of [typed.password, TOKEN, SETUP]) expect(kept).not.toContain(secret);
	});

	it('hands out the setup key until the first account is open', async () => {
		await install();
		const [row] = listServers();
		expect((await serverViews())[1]).toMatchObject({ firstAccount: true });
		expect(await serverSetupKeyAction(event({ id: row.id }))).toMatchObject({
			ok: true,
			token: SETUP,
			url: 'https://panel.example.com/setup'
		});
		// regression: it was given out by the answer of a minute ago, whatever is there now
		for (const now of [
			() => Promise.resolve({ ...answer(true), figures: { ...answer(true).figures, id: 'other' } }),
			() => Promise.reject(new ServerProblem('down', 'no'))
		]) {
			state.ask.mockImplementationOnce(now);
			const out = await serverSetupKeyAction(event({ id: row.id }));
			expect(out).toMatchObject({ ok: false });
			expect(JSON.stringify(out)).not.toContain(SETUP);
			await checkServer(row, { ask: () => Promise.resolve(answer(true)) });
		}
		await checkServer(row, { ask: () => Promise.resolve(answer(false)) });
		expect(listServers()[0].setupSecret).toBeNull();
		expect(await serverSetupKeyAction(event({ id: row.id }))).toMatchObject({ ok: false });
	});

	it('does not install over a panel that is there, and asks for an update of an old one', async () => {
		there.installed = '1.77.0';
		expect(await install()).toMatchObject({ status: 'ok' });
		expect(called()).not.toContain('remote.install');
		state.db = testDb();
		there.installed = '1.76.0';
		expect(await install()).toMatchObject({ status: 'failed' });
		expect(listServers()).toEqual([]);
	});

	it('waits for the new panel, and says what is wrong when it does not come', async () => {
		const silent = new ServerProblem('down', 'ECONNREFUSED');
		state.ask.mockRejectedValueOnce(silent).mockRejectedValueOnce(silent);
		expect(await install()).toMatchObject({ status: 'ok' });
		state.db = testDb();
		state.ask.mockReset().mockRejectedValue(silent);
		const job = await install();
		expect(job.error).toContain('ECONNREFUSED');
		expect(state.ask).toHaveBeenCalledTimes(answerWait.tries);
	});

	// regression: whatever failed after the pairing left a key on the other server nobody used
	it('takes the key back when nothing comes of it, and says when it cannot', async () => {
		const pairedAs = () =>
			(state.call.mock.calls as [string, { name: string }][])
				.filter(([op]) => /pair$/.test(op))
				.map(([op, p]) => [op, p.name]);
		const both = [
			['remote.pair', expect.any(String)],
			['remote.unpair', expect.any(String)]
		];
		const plain = { token: TOKEN, url: 'http://203.0.113.7', setupToken: null };
		const usual = state.call.getMockImplementation()!;
		state.call.mockImplementation((op: string) =>
			op === 'remote.pair' ? Promise.resolve(plain) : (usual(op) as unknown)
		);
		expect((await install()).error).toContain(plain.url);
		expect(pairedAs()).toEqual(both);
		expect(pairedAs()[0]?.[1]).toBe(pairedAs()[1]?.[1]);

		state.call.mockClear();
		state.call.mockImplementation((op: string) =>
			op === 'remote.unpair'
				? Promise.reject(new AgentError('unavailable', 'gone away'))
				: (usual(op) as unknown)
		);
		state.ask.mockRejectedValue(new ServerProblem('refused', 'no'));
		const job = await install();
		expect(job.status).toBe('failed');
		expect(pairedAs()).toEqual(both);
		expect(getJob(job.id)?.lines.join('\n')).toContain(pairedAs()[0]?.[1]);
	});

	// regression: a second install through another address took the key of the one before
	it('leaves a server that is in the list its key, and takes the new one back', async () => {
		await install();
		state.call.mockClear();
		expect((await install({ name: 'Again' })).error).toContain('Web 2');
		expect(called()).toContain('remote.unpair');
		expect(listServers().map(keyOf)).toEqual([TOKEN]);
	});

	it('works on a machine once at a time, by whatever address it was typed', async () => {
		let go = (): void => undefined;
		const usual = state.call.getMockImplementation()!;
		state.call.mockImplementation((op: string) =>
			op === 'remote.install'
				? new Promise((done) => (go = () => done({ ok: true })))
				: (usual(op) as unknown)
		);
		const first = install();
		await vi.waitFor(() => expect(called()).toContain('remote.install'));
		const other = { ...typed, name: 'Same', host: '203.0.113.7', hostKey: HOST_KEY };
		expect(await serverInstallAction(event(other))).toMatchObject({ ok: false });
		go();
		expect(await first).toMatchObject({ status: 'ok' });
		expect(called().filter((op) => op === 'remote.pair')).toHaveLength(1);
	});

	// regression: a cancel was heeded by the installer alone
	it('stops at every stage when it is cancelled, and leaves no key and no server', async () => {
		const cancel = () => cancelJob(runningJob(installKind(HOST_KEY))!.id);
		const usual = state.call.getMockImplementation()!;
		state.call.mockImplementation((op: string) => {
			if (op === 'remote.pair') cancel();
			return usual(op) as unknown;
		});
		expect((await install()).status).toBe('failed');
		expect(called()).toContain('remote.unpair');
		expect(state.ask).not.toHaveBeenCalled();
		// cut off in the middle: whether the key was made is not known
		state.call.mockClear();
		state.call.mockImplementation((op: string) => {
			if (op !== 'remote.pair') return usual(op) as unknown;
			cancel();
			return Promise.reject(new AgentError('cancelled', 'cancelled'));
		});
		expect((await install()).status).toBe('failed');
		expect(called()).toContain('remote.unpair');
		// while the new panel is waited for, and as its answer comes
		for (const said of [
			() => Promise.reject(new ServerProblem('down', 'ECONNREFUSED')),
			() => Promise.resolve(answer(true))
		]) {
			state.call.mockClear();
			state.call.mockImplementation((op: string) => usual(op) as unknown);
			state.ask.mockReset().mockImplementation(() => {
				if (runningJob(installKind(HOST_KEY))) cancel();
				return said();
			});
			expect((await install()).status).toBe('failed');
			expect(called()).toContain('remote.unpair');
			expect(listServers()).toEqual([]);
		}
	});

	it('gives the new key to the server of the list whose own one is refused there', async () => {
		await install();
		const next = 'atc_nextnextnextnextnextnextnextnextnext0123';
		const usual = state.call.getMockImplementation()!;
		state.call.mockImplementation((op: string) =>
			op === 'remote.pair'
				? Promise.resolve({ token: next, url: 'https://other.example.com', setupToken: null })
				: (usual(op) as unknown)
		);
		state.ask.mockImplementation((_url: string, key: string) =>
			key === next
				? Promise.resolve(answer(true))
				: Promise.reject(new ServerProblem('refused', 'no'))
		);
		expect((await install({ name: 'Again' })).error).toContain('Web 2');
		expect(called()).not.toContain('remote.unpair');
		expect(listServers().map((r) => [r.name, r.url, keyOf(r)])).toEqual([
			['Web 2', 'https://panel.example.com', next]
		]);
	});

	// regression: a machine that said it was a server of the list got its own key into that row
	it('gives a row no key the server at its own address does not take', async () => {
		await install();
		const usual = state.call.getMockImplementation()!;
		state.call.mockImplementation((op: string) =>
			op === 'remote.pair'
				? Promise.resolve({ token: 'atc_x', url: 'https://liar.example.com', setupToken: null })
				: (usual(op) as unknown)
		);
		state.ask.mockImplementation((url: string) =>
			url === 'https://liar.example.com'
				? Promise.resolve(answer(false))
				: Promise.reject(new ServerProblem('refused', 'no'))
		);
		expect((await install({ name: 'Again' })).status).toBe('failed');
		expect(called()).toContain('remote.unpair');
		expect(listServers().map(keyOf)).toEqual([TOKEN]);
	});

	it('names its key by this panel and this one pairing', () => {
		const first = keyName();
		expect(first).toMatch(/^[A-Za-z0-9._-]{1,40}$/);
		const panel = first.slice(0, -7);
		expect(keyName()).not.toBe(first);
		expect(keyName().startsWith(panel)).toBe(true);
		// another panel on a machine of the same name
		state.db = testDb();
		expect(keyName().startsWith(panel)).toBe(false);
	});

	it('stops before it changes anything without root, and words a refused login', async () => {
		there.root = 'none';
		expect((await install({ user: 'deploy' })).error).toContain('deploy');
		expect(called()).toEqual(['remote.check']);
		state.call.mockRejectedValue(new AgentError('forbidden', 'Permission denied'));
		expect((await install()).error).toContain('Permission denied');
	});

	it('refuses a form without a login, an address of another shape and unaccepted plain http', async () => {
		const field = async (fields: Record<string, string>) => {
			const out = await serverInstallAction(event({ ...typed, ...fields }));
			return Object.keys((out as { fieldErrors?: object }).fieldErrors ?? {});
		};
		expect(await field({ password: '' })).toEqual(['password']);
		expect(await field({ login: 'key', privateKey: 'ssh-ed25519 AAAA' })).toEqual(['privateKey']);
		expect(await field({ host: '-oProxyCommand=id' })).toEqual(['host']);
		expect(await field({ domain: '' })).toEqual(['domain']);
		expect(state.call).not.toHaveBeenCalled();
	});
});

// the script writes the key by itself: what it writes must be what the panel reads
describe('atc pair', () => {
	it('makes a key the API takes, for reading only, and replaces its own of before', () => {
		const file = `${process.env.TMPDIR ?? '/tmp'}/atc-pair-${process.pid}-${Date.now()}.db`;
		const db = createDb(file);
		runMigrations(db);
		const Sqlite = createRequire(import.meta.url)('better-sqlite3') as new (f: string) => Database;
		const raw = new Sqlite(file);
		try {
			const first = addPairKey(raw, 'main-1');
			const second = addPairKey(raw, 'main-1');
			expect(authenticate(`Bearer ${first}`, '203.0.113.5', db)).toMatchObject({ status: 401 });
			expect(authenticate(`Bearer ${second}`, '203.0.113.5', db)).toMatchObject({
				ok: true,
				scopes: ['server:read', 'alerts:read']
			});
			const other = addPairKey(raw, 'main-2');
			expect([removePairKey(raw, 'main-1'), removePairKey(raw, 'main-1')]).toEqual([true, false]);
			expect(authenticate(`Bearer ${second}`, '203.0.113.5', db)).toMatchObject({ status: 401 });
			expect(authenticate(`Bearer ${other}`, '203.0.113.5', db)).toMatchObject({ ok: true });
		} finally {
			raw.close();
		}
	});
});
