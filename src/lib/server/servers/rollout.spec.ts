import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { createDb } from '#lib/server/db/index.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { remoteServer } from '#lib/server/db/schema.js';
import { cancelJob, follow, resetJobs, type Job } from '#lib/server/platform/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { updatable } from '#lib/servers.js';

const state = vi.hoisted(() => ({ db: null as ReturnType<typeof createDb> | null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<Record<string, unknown>>()),
	getDb: () => state.db
}));
import { askServer, Declined } from './ask.js';
import { actOnPart, callText, partsOf } from './parts.js';
import { pace, updateServers } from './rollout.js';
import { addServer, serverViews, type ServerRow } from './servers.js';

const KEY = 'atc_abcdefghijklmnopqrstuvwxyz0123456789';
const open: (() => void)[] = [];
const normal = { ...pace };
beforeEach(() => {
	state.db = testDb();
	Object.assign(pace, { everyMs: 5, idleMs: 60, silentMs: 200, settleMs: 5, endMs: 5000 });
});
afterEach(() => {
	resetJobs();
	Object.assign(pace, normal);
	for (const close of open.splice(0)) close();
});

/**
 * A server whose panel can be updated. `newest`: the release it finds. `looks`: what becomes of it,
 * one step each time it is asked how the update stands.
 */
async function panel(name: string, looks: (() => void)[] = []) {
	const s = {
		version: '1.0.0',
		newest: '1.1.0',
		waiting: false,
		last: null as { id: string; version: string; status: string; error: string | null } | null,
		alerts: [] as { title: string; severity: string; since: string }[],
		gone: false,
		asked: [] as { at: number; to: string; body: unknown }[],
		started: 0,
		ended: 0
	};
	const run =
		(status: string, error: string | null = null) =>
		() => {
			s.last = { id: 'run', version: s.newest, status, error };
		};
	const well = () => {
		run('done')();
		s.version = s.newest;
		s.ended = performance.now();
	};
	const steps = looks.length ? [...looks] : [run('running'), well];
	const server = createServer((req, res) => {
		const say = (status: number, body: unknown) =>
			res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
		let text = '';
		req.on('data', (d: Buffer) => (text += d.toString()));
		req.on('end', () => {
			const to = `${req.method} ${(req.url ?? '').replace('/api/v1', '')}`;
			if (to !== 'GET /alerts')
				s.asked.push({ at: performance.now(), to, body: text && JSON.parse(text) });
			if (to === 'GET /server')
				return say(200, {
					...{ id: name, version: s.version, hostname: name, at: null, uptimeSec: 1, cores: 1 },
					...{ cpuPct: 1, memory: null, disk: { totalBytes: 2, usedBytes: 1 }, load: null },
					...{ openAlerts: 0, panelUpdate: s.newest, needsSetup: false, scopes: ['server:write'] }
				});
			if (to === 'GET /alerts') return say(200, s.alerts);
			if (to === 'GET /server/update') {
				if (s.started) steps.shift()?.();
				if (s.gone) return say(502, 'restarting');
				return say(200, {
					version: s.version,
					available: s.version === s.newest ? null : s.newest,
					waiting: s.waiting,
					last: s.last
				});
			}
			if (to === 'POST /server/update') {
				const wanted = (JSON.parse(text) as { version?: string }).version;
				if (s.version === s.newest) return say(409, { error: 'up_to_date' });
				if (wanted && wanted !== s.newest) return say(409, { error: 'other_version' });
				s.started = performance.now();
				// the answer to this is followed by one look for the newest version
				steps.unshift(() => undefined);
				return say(200, { ok: true });
			}
			if (to === 'GET /services')
				return say(200, [{ name: 'nginx.service', description: 'Web', active: 'active' }]);
			if (to.startsWith('GET /containers'))
				return say(
					200,
					Array.from({ length: to.includes('offset=0') ? 500 : 2 }, (_, i) => ({
						...{ name: `c${i}`, image: 'busybox', state: i % 2 ? 'running' : 'exited' }
					}))
				);
			if (to.startsWith('GET /apps')) return say(404, { error: 'not_found' });
			if (to === 'POST /services/a%40b.service/stop') return say(200, { ok: true });
			return say(403, { error: 'scope', needed: 'x' });
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	open.push(() => server.close());
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const row = addServer({ name, url, key: KEY }, await askServer(url, KEY), state.db!);
	s.asked.length = 0;
	return { s, row, run, well };
}
const ids = (...of: { row: ServerRow }[]) => of.map((p) => p.row.id);
async function ended(job: Job): Promise<string | null> {
	await follow(job, () => undefined).catch(() => undefined);
	return job.error;
}

describe('updating the panels of several servers', { timeout: 20_000 }, () => {
	it('updates the first alone and the next ones side by side, to the same version', async () => {
		const [a, b, c] = [await panel('a'), await panel('b'), await panel('c')];
		const job = updateServers(ids(a, b, c), 2);
		expect(await ended(job)).toBeNull();
		for (const { s } of [a, b, c]) expect(s.version).toBe('1.1.0');
		const posts = (p: typeof a) => p.s.asked.filter((x) => x.to.startsWith('POST'));
		expect(posts(a)[0].body).toEqual({});
		expect(posts(b)[0].body).toEqual({ version: '1.1.0' });
		expect(Math.min(b.s.started, c.s.started)).toBeGreaterThan(a.s.ended);
		expect(Math.max(b.s.started, c.s.started)).toBeLessThan(Math.min(b.s.ended, c.s.ended));
		expect(job.lines.at(-1)).toMatch(/: a, (b, c|c, b)$/);
	});

	it('leaves the rest alone when one fails, goes back, or has a new critical alert', async () => {
		const cases: [(p: Awaited<ReturnType<typeof panel>>) => void, string][] = [
			[(p) => p.run('failed', 'no space left')(), 'no space left'],
			[(p) => p.run('rolled_back')(), 'rolled_back'],
			[
				(p) => {
					p.well();
					p.s.alerts.push({ title: 'Caddy down', severity: 'critical', since: 'now' });
				},
				'Caddy down'
			]
		];
		for (const [i, [end, why]] of cases.entries()) {
			state.db = testDb();
			const steps: (() => void)[] = [];
			const bad = await panel(`bad${i}`, [() => steps[0]()]);
			steps.push(() => end(bad));
			const next = await panel(`next${i}`);
			const job = updateServers(ids(bad, next), 1);
			expect(await ended(job)).toContain(why);
			expect(next.s.started).toBe(0);
			expect(job.lines.at(-1)).toContain(m.servers_update_sum_rest({ names: `next${i}` }));
		}
	});

	it('waits for the work there and for a panel that restarts, but not for ever', async () => {
		const a = await panel('a', [
			() => (a.s.waiting = true),
			() => undefined,
			() => {
				a.s.waiting = false;
				a.run('running')();
			},
			() => (a.s.gone = true),
			() => {
				a.s.gone = false;
				a.well();
			}
		]);
		expect(await ended(updateServers(ids(a), 1))).toBeNull();
		const idle = await panel('idle', [() => undefined]);
		expect(await ended(updateServers(ids(idle), 1))).toContain(m.servers_update_idle());
		const silent = await panel('silent', [() => (silent.s.gone = true)]);
		expect(await ended(updateServers(ids(silent), 1))).toContain(m.servers_update_silent());
	});

	it('passes one that is on the newest version, and stops at one that finds another', async () => {
		const [a, b, c] = [await panel('a'), await panel('b'), await panel('c')];
		a.s.version = a.s.newest;
		b.s.newest = '1.2.0';
		expect(await ended(updateServers(ids(a, b, c), 1))).toContain(m.servers_update_other_version());
		expect([a.s.started, b.s.started, c.s.started]).toEqual([0, 0, 0]);
	});

	// regression: a first one with nothing to do counted as tried, and one that was ahead ended it all
	it('tries one alone even when the first has the version, and passes one that got it meanwhile', async () => {
		const [a, b, c, d] = [await panel('a'), await panel('b'), await panel('c'), await panel('d')];
		a.s.version = a.s.newest;
		d.s.version = d.s.newest;
		d.s.newest = '1.2.0';
		expect(await ended(updateServers(ids(a, b, c, d), 2))).toBeNull();
		expect(a.s.started).toBe(0);
		expect(c.s.started).toBeGreaterThan(b.s.ended);
		expect(d.s.started).toBe(0);
	});

	it('does not touch another machine at the address, and begins no other once it is stopped', async () => {
		const [a, b] = [await panel('a', [() => undefined]), await panel('b')];
		pace.idleMs = 5000;
		const job = updateServers(ids(a, b), 1);
		await vi.waitFor(() => expect(a.s.started).toBeGreaterThan(0));
		cancelJob(job.id);
		await ended(job);
		expect(job.status).toBe('failed');
		expect(b.s.started).toBe(0);
		// (by name, the one that stands there now is not the one that was added)
		state
			.db!.update(remoteServer)
			.set({ machine: 'another' })
			.where(eq(remoteServer.id, b.row.id))
			.run();
		expect(await ended(updateServers(ids(b), 1))).toContain(m.servers_error_other_machine());
		expect(b.s.started).toBe(0);
	});
});

describe('what runs on another server', () => {
	it('is read whole, in the words of the panel, and told apart when it may not be read', async () => {
		const { row } = await panel('a');
		expect(await partsOf(row, 'services')).toEqual([
			{ id: 'nginx.service', name: 'nginx.service', detail: 'Web', state: 'active' }
		]);
		const all = await partsOf(row, 'containers');
		expect(all).toHaveLength(502);
		expect(all.slice(0, 2).map((p) => p.state)).toEqual(['inactive', 'active']);
		await expect(partsOf(row, 'apps')).rejects.toThrow(m.event_server_too_old());
		await actOnPart(row, 'services', 'a@b.service', 'stop');
		await expect(actOnPart(row, 'containers', 'x', 'stop')).rejects.toThrow(m.servers_key_lacks());
	});

	// regression: a takeover said "did not take it: HTTP 502" of a server whose panel was stopped
	it('says that the panel is stopped when only the web server of that machine answers', () => {
		expect(callText(new Declined(502, 'HTTP 502'))).toBe(m.servers_panel_stopped({ status: 502 }));
		expect(callText(new Declined(503, 'busy'))).toBe(m.servers_declined({ reason: 'busy' }));
		expect(callText(new Declined(500, 'HTTP 500'))).toBe(
			m.servers_declined({ reason: 'HTTP 500' })
		);
	});

	it('can be updated from here only with a key that may', async () => {
		await panel('a');
		const [own, a] = await serverViews();
		expect([updatable(own), updatable(a)]).toEqual([false, true]);
		expect(updatable({ ...a, figures: { ...a.figures!, scopes: ['server:read'] } })).toBe(false);
		expect(updatable({ ...a, figures: { ...a.figures!, scopes: undefined } })).toBe(false);
		expect(updatable({ ...a, state: 'down' })).toBe(false);
	});
});
