// A deploy that hands the visitors to a stand-in while the process is made anew.
import { fakeAgent, okFetch, downFetch } from './deploy-testing.js';
import { atRest, holdTurn, settledNow } from '#lib/server/platform/turns-testing.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { forgetStandby, keptStandbys, resumeStandbys, routeApp, standbyPort } from './standby.js';
import { appTurnLater, inAppTurn } from './app-turn.js';
import { tendStandbys } from './standby-tend.js';
import {
	releasePort,
	reservePort,
	setAsideFor,
	setAsidePorts
} from '#lib/server/host/host-ports.js';
import { getSetting } from '#lib/server/settings.js';
import { app, deployRecovery } from '#lib/server/db/schema.js';
import { createApp, getApp, setCurrentRelease, setZeroDowntime } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { restartCurrent } from '#lib/server/apps/restart.js';
import { runDeploy } from '#lib/server/apps/deploy.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('a deploy without a gap', () => {
	// what a test before left in memory is not this one's
	beforeEach(() => {
		for (const { id } of setAsidePorts()) forgetStandby(id, testDb());
	});
	const OLD = '/srv/apps/shop/releases/old';
	const setup = (healthPath: string | null = '/') => {
		const db = testDb();
		const input = { name: 'Shop', source: { kind: 'archive' }, script: 'index.js', healthPath };
		createApp(appInput.parse({ ...input, healthTimeoutMs: 5000 }), db);
		setCurrentRelease('shop', OLD, db);
		setZeroDowntime('shop', true, db);
		const { agent, calls } = fakeAgent();
		const order: string[] = [];
		const lines: string[] = [];
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, p: Record<string, unknown>, o?: unknown) => {
			if (op === 'pm2.start') order.push(`start ${p.name as string}`);
			if (op === 'pm2.action') order.push(`${p.action as string} ${p.name as string}`);
			if (op === 'fs.delete' && JSON.stringify(p).includes('/releases/'))
				order.push('delete release');
			return call(op, p, o);
		}) as typeof agent.call;
		const run = (over: Record<string, unknown> = {}, signal?: AbortSignal) =>
			runDeploy(
				getApp('shop', db)!,
				{
					kind: 'archive',
					actor: 'admin',
					archivePath: '/srv/apps/shop/uploads/a.zip',
					signal,
					emit: (l) => lines.push(l)
				},
				{
					agent,
					db,
					fetch: okFetch,
					arch: 'x64',
					nodeExec: '/opt/node',
					settleMs: 0,
					drainMs: 0,
					freePort: (id: string) => {
						setAsideFor(id, 3999, db);
						return Promise.resolve(3999);
					},
					guard: () => Promise.resolve(null),
					route: (id: string, port: number | null) =>
						routeApp(id, port, () => Promise.resolve(order.push(`route ${port ?? 'own'}`))),
					...over
				}
			);
		return { db, agent, calls, order, lines, run };
	};
	/** Answers per port. */
	const byPort = (answers: Record<number, typeof fetch>) =>
		((url: string | URL, init?: RequestInit) =>
			answers[Number(new URL(url).port)](url, init)) as typeof fetch;

	it('moves the visitors to the checked release while the process of the app is made anew', async () => {
		const { db, calls, order, run } = setup();
		const out = await run();
		expect(out.status).toBe('ok');
		expect(order).toEqual([
			'start app-shop:atc-standby',
			'route 3999',
			'start app-shop',
			'route own',
			'delete app-shop:atc-standby'
		]);
		const [beside, own] = calls
			.filter((c) => c.op === 'pm2.start')
			.map((c) => c.params as { cwd: string; env: { PORT: string } });
		// from the release itself: `current` still leads to the live one
		expect(beside).toMatchObject({ cwd: out.releaseDir, env: { PORT: '3999' } });
		expect(own.cwd).toBe('/srv/apps/shop/current');
		expect(own.env.PORT).toBe(String(getApp('shop', db)!.port));
		expect(out.processNames).toEqual(['app-shop']);
		expect(standbyPort('shop')).toBeUndefined();
	});

	it(
		'leaves the live release and its visitors alone when the new one is not healthy',
		{ timeout: 20_000 },
		async () => {
			const { db, order, run } = setup();
			const out = await run({ fetch: byPort({ 3999: downFetch }) });
			expect(out.status).toBe('failed');
			expect(out.error).toContain('beside the live one');
			expect(order).toEqual([
				'start app-shop:atc-standby',
				'delete app-shop:atc-standby',
				'delete release'
			]);
			expect(getApp('shop', db)!.currentRelease).toBe(OLD);
		}
	);

	it(
		'keeps the visitors on the checked release until the previous one is back',
		{ timeout: 20_000 },
		async () => {
			const { db, order, run } = setup();
			const port = getApp('shop', db)!.port;
			let starts = 0;
			const out = await run({
				fetch: byPort({
					3999: okFetch,
					[port]: (...a: Parameters<typeof fetch>) => {
						starts = order.filter((o) => o === 'start app-shop').length;
						return starts > 1 ? okFetch(...a) : downFetch(...a);
					}
				})
			});
			expect(out.status).toBe('rolled_back');
			// the folder goes last: the stand-in runs from it
			expect(order).toEqual([
				'start app-shop:atc-standby',
				'route 3999',
				'start app-shop',
				'start app-shop',
				'route own',
				'delete app-shop:atc-standby',
				'delete release'
			]);
		}
	);

	// regression: "stop" in the last check left the note that the app works on its own port,
	// from the release that goes: the visitors were sent to a port the previous one is dead on
	it('keeps the visitors with the stand-in when a stop is followed by a dead previous release', async () => {
		const { db, order, run } = setup();
		const port = getApp('shop', db)!.port;
		const stop = new AbortController();
		let own = 0;
		const answers = byPort({
			3999: okFetch,
			[port]: (...a: Parameters<typeof fetch>) => {
				if (own++ > 0) return downFetch(...a);
				stop.abort();
				return okFetch(...a);
			}
		});
		const out = await run({ fetch: answers }, stop.signal);
		expect(out.error).toContain('stopped by the user');
		expect(order).not.toContain('route own');
		expect(standbyPort('shop')).toBe(3999);
	}, 20_000);

	it('asks the health path that is saved when it starts, not when the build began', async () => {
		const { db, agent, run } = setup('/wrong');
		const asked: string[] = [];
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, ...a: unknown[]) => {
			if (op === 'fs.extract')
				db.update(app).set({ healthPath: '/right' }).where(eq(app.id, 'shop')).run();
			return call(op, ...a);
		}) as typeof agent.call;
		const f = ((url: string | URL) => {
			asked.push(new URL(url).pathname);
			return Promise.resolve(new Response('', { status: 200 }));
		}) as typeof fetch;
		expect((await run({ fetch: f })).status).toBe('ok');
		expect([...new Set(asked)]).toEqual(['/right']);
	});

	// regression: "start after deploy" off, five deploys later its folder was gone
	it('keeps the release the app still runs from when a deploy does not start it', async () => {
		const { db, agent, calls, run } = setup();
		db.update(app).set({ startAfterDeploy: false }).where(eq(app.id, 'shop')).run();
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, p: { paths?: string[] }, o: unknown) => {
			if (op === 'pm2.list')
				return Promise.resolve({ processes: [{ name: 'app-shop', status: 'online', pid: 77 }] });
			if (op === 'fs.realpath')
				return Promise.resolve({
					paths: p.paths!.map((x) => x.replace('/proc/77/cwd', '/srv/apps/shop/releases/r1/web'))
				});
			return call(op, p, o);
		}) as typeof agent.call;
		expect((await run()).status).toBe('ok');
		const last = calls.filter((c) => c.op === 'job.runSteps').at(-1)!;
		expect(JSON.stringify(last.params)).toContain("'releases/r1/'");
	});

	it('goes on in place without a health check, and when Caddy does not take the change', async () => {
		const bare = setup(null);
		expect((await bare.run()).status).toBe('ok');
		expect(bare.order).toEqual(['start app-shop']);
		const refused = setup();
		const route = (id: string, port: number | null) =>
			routeApp(id, port, () => Promise.reject(new Error('caddy says no')));
		expect((await refused.run({ route })).status).toBe('ok');
		// the list of the fake pm2 never forgets a name: it is asked to go twice
		expect([...new Set(refused.order)]).toEqual([
			'start app-shop:atc-standby',
			'delete app-shop:atc-standby',
			'start app-shop'
		]);
		expect(standbyPort('shop')).toBeUndefined();
	});

	it('keeps the stand-in while Caddy does not take the way back; the next deploy ends it', async () => {
		const { db, order, lines, run } = setup();
		const oneWay = (id: string, port: number | null) =>
			routeApp(id, port, () =>
				port === null ? Promise.reject(new Error('caddy is away')) : Promise.resolve()
			);
		expect((await run({ route: oneWay })).status).toBe('ok');
		expect(order).toEqual(['start app-shop:atc-standby', 'start app-shop']);
		expect(lines.some((l) => l.includes('app-shop:atc-standby stays'))).toBe(true);
		expect(standbyPort('shop')).toBe(3999);
		order.length = 0;
		// the visitors are with it still: the app is started anew under them, and then it goes
		expect((await run()).status).toBe('ok');
		expect(order).toEqual(['start app-shop', 'route own', 'delete app-shop:atc-standby']);
		expect(standbyPort('shop')).toBeUndefined();
		expect(keptStandbys(db)).toEqual({});
	});

	describe('when neither release answers on the port of the app', () => {
		/** Healthy beside the live one, dead on the port of the app; `own`: what is there now. */
		const dead = async () => {
			const s = setup();
			// two waits for an app that never answers: the shortest a form takes is five seconds
			s.db.update(app).set({ healthTimeoutMs: 200 }).run();
			const port = getApp('shop', s.db)!.port;
			const own = { fetch: downFetch };
			const f = byPort({ 3999: okFetch, [port]: (...a) => own.fetch(...a) });
			const out = await s.run({ fetch: f });
			return { ...s, own, f, out };
		};
		const tend = (s: Awaited<ReturnType<typeof dead>>, over = {}) =>
			tendStandbys({
				agent: s.agent,
				db: s.db,
				fetch: s.f,
				drainMs: 0,
				apartMs: 0,
				guard: () => Promise.resolve(null),
				route: (id, port) =>
					routeApp(id, port, () => Promise.resolve(s.order.push(`route ${port ?? 'own'}`))),
				...over
			});

		// regression: the ends of two deploys looked one right after the other, and two answers within
		// a moment passed for an app that works again
		it('counts two answers only when some time lies between them, and looks once at a time', async () => {
			const s = await dead();
			s.order.length = 0;
			s.own.fetch = okFetch;
			const looks = vi.fn(okFetch);
			const over = { apartMs: 60_000, fetch: looks };
			await Promise.all([tend(s, over), tend(s, over)]);
			expect(looks).toHaveBeenCalledTimes(1);
			for (let i = 0; i < 3; i++) await tend(s, over);
			expect(s.order).toEqual([]);
			expect(standbyPort('shop')).toBe(3999);
			await tend(s);
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
		});

		// regression: a deploy began to change the processes while the look took the stand-in away
		it('is not looked at while its processes are at work, and a deploy waits for the look', async () => {
			const s = await dead();
			s.order.length = 0;
			s.own.fetch = okFetch;
			await inAppTurn('shop', () => tend(s));
			await tend(s);
			expect(s.order).toEqual([]);
			let go = () => undefined as void;
			const held = new Promise<void>((r) => (go = r));
			const route = (id: string, port: number | null) =>
				routeApp(id, port, () => held.then(() => void s.order.push(`route ${port ?? 'own'}`)));
			const look = tend(s, { route });
			await vi.waitFor(() => expect(standbyPort('shop')).toBeUndefined());
			const calls = vi.spyOn(s.agent, 'call');
			const deploy = s.run({ fetch: s.f });
			await atRest(() => calls.mock.calls.length);
			expect(s.order).toEqual([]);
			go();
			await look;
			expect((await deploy).status).toBe('ok');
			// the look has ended the old stand-in before the deploy makes its own
			expect(s.order.slice(0, 3)).toEqual([
				'route own',
				'delete app-shop:atc-standby',
				'start app-shop:atc-standby'
			]);
		});

		it('leaves the visitors with the checked one, until the app answers twice', async () => {
			const s = await dead();
			expect(s.out.status).toBe('failed');
			expect(s.out.error).toContain('the visitors stay with the new release');
			expect(s.lines.filter((l) => l.includes('the visitors stay with /'))).toHaveLength(1);
			// neither the way back nor the stand-in or the folder it runs from went
			expect(s.order).toEqual([
				'start app-shop:atc-standby',
				'route 3999',
				'start app-shop',
				'start app-shop'
			]);
			expect(standbyPort('shop')).toBe(3999);
			expect(Object.keys(keptStandbys(s.db))).toEqual(['shop']);
			s.order.length = 0;
			await tend(s);
			s.own.fetch = okFetch;
			await tend(s);
			expect(s.order).toEqual([]);
			await tend(s);
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(standbyPort('shop')).toBeUndefined();
			expect(keptStandbys(s.db)).toEqual({});
		});

		// regression: a program that took the port and answered 200 there would have got the visitors
		it('does not go to another program that answers on the port of the app', async () => {
			const s = await dead();
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			s.agent.call = ((op: string, ...a: unknown[]) =>
				op === 'net.listener'
					? Promise.resolve({ listening: 1, strangers: ['app-other'] })
					: call(op, ...a)) as never;
			s.own.fetch = okFetch;
			for (let i = 0; i < 3; i++) await tend(s);
			expect(standbyPort('shop')).toBe(3999);
			const out = await s.run({ fetch: s.f });
			expect(out.status).toBe('failed');
			expect(out.error).toContain('answered by a program that is not the app');
			s.db.update(app).set({ healthTimeoutMs: 1000 }).run();
			const again = { agent: s.agent, db: s.db, fetch: s.f, nodeExec: '/opt/node' };
			await expect(restartCurrent(getApp('shop', s.db)!, again)).rejects.toThrow('visitors stay');
			expect(standbyPort('shop')).toBe(3999);
			s.agent.call = call as never;
			await tend(s);
			await tend(s);
			expect(standbyPort('shop')).toBeUndefined();
		});

		// regression: a process pm2 did not let go of was forgotten with its port and its rules, or kept
		// as the one that has the visitors, which the next start of the panel sent back to it
		it('keeps its port while its process cannot be removed, and tries again', async () => {
			const s = await dead();
			s.own.fetch = okFetch;
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			const stuck = ((op: string, p: { action?: string }, ...a: unknown[]) =>
				op === 'pm2.action' && p.action === 'delete'
					? Promise.reject(new AgentError('exec_failed', 'pm2 is stuck'))
					: call(op, p, ...a)) as never;
			await tend(s, { agent: { call: stuck } });
			await tend(s, { agent: { call: stuck } });
			expect(s.order).toContain('route own');
			expect(standbyPort('shop')).toBeUndefined();
			expect(keptStandbys(s.db)).toEqual({});
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			// the panel starts anew: the visitors stay with the app, the port stays closed
			releasePort('shop', testDb());
			expect(resumeStandbys(s.db)).toBe(0);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			expect(standbyPort('shop')).toBeUndefined();
			const guarded: string[] = [];
			const guard = (id: string) => Promise.resolve((guarded.push(id), null));
			await tend(s, { guard });
			expect(setAsidePorts()).toEqual([]);
			expect(guarded).toEqual(['shop']);
			releasePort('shop', testDb());
			resumeStandbys(s.db);
			expect(setAsidePorts()).toEqual([]);
		});

		// regression: only the memory of the panel knew the port of a deploy it ended in, and the rules
		// of the VPN no longer closed it at the next start while the process was still there
		it('stays closed after a panel that ended in the middle, until the process is gone', async () => {
			const s = setup();
			setAsideFor('shop', 3999, s.db);
			releasePort('shop', testDb());
			resumeStandbys(s.db);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			// the cut deploy is put right first
			const cut = {
				appId: 'shop',
				releaseDir: '/srv/apps/shop/releases/new',
				switched: true,
				wasRunning: true,
				state: 'waiting' as const,
				nextAt: '2026-12-26T00:00:00.000Z',
				createdAt: '2026-12-26T00:00:00.000Z'
			};
			s.db.insert(deployRecovery).values(cut).run();
			const deps = {
				agent: s.agent,
				db: s.db,
				fetch: okFetch,
				drainMs: 0,
				guard: () => Promise.resolve(null),
				route: (_: string, port: number | null) =>
					Promise.resolve(void s.order.push(`route ${port ?? 'own'}`))
			};
			await tendStandbys(deps);
			expect(s.order).toEqual([]);
			s.db.delete(deployRecovery).run();
			await tendStandbys(deps);
			// the web server may still lead to it: first the way back
			expect(s.order).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(setAsidePorts()).toEqual([]);
			expect(getSetting('standby_ports', s.db)).toBeUndefined();
		});

		// regression: a restart that waited for a deploy started the app as it had been before it
		it('is not in the way of a restart, which starts the app as it is at its turn', async () => {
			const s = setup();
			const old = getApp('shop', s.db)!;
			const deps = { agent: s.agent, db: s.db, fetch: okFetch, nodeExec: '/opt/node' };
			const deploy = await holdTurn(appTurnLater, 'shop');
			const restart = restartCurrent(old, deps);
			await settledNow();
			expect(s.order).toEqual([]);
			s.db.update(app).set({ port: 4555 }).run();
			await deploy.free();
			await restart;
			expect(s.order).toEqual(['start app-shop']);
			const start = s.calls.find((c) => c.op === 'pm2.start');
			expect(start?.params).toMatchObject({ env: { PORT: '4555' } });
			const removal = await holdTurn(appTurnLater, 'shop');
			const late = restartCurrent(old, deps);
			s.db.delete(app).run();
			const refused = expect(late).rejects.toThrow('the app is gone');
			await removal.free();
			await refused;
			expect(s.order).toEqual(['start app-shop']);
		});

		// regression: a deploy that failed while it was built looked after the stand-in without a turn
		it('is left to who has the app when a deploy fails before its own turn', async () => {
			const s = await dead();
			const restart = await holdTurn(appTurnLater, 'shop');
			let over = false;
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			let calls = 0;
			const broken = ((op: string, ...a: unknown[]) => {
				calls++;
				return op === 'job.runSteps' || op === 'fs.extract'
					? Promise.reject(new Error('the build broke'))
					: call(op, ...a);
			}) as never;
			const deploy = s.run({ agent: { call: broken } }).finally(() => (over = true));
			await atRest(() => calls);
			expect(over).toBe(false);
			// the restart sent the visitors back meanwhile: the deploy must not note the stand-in again
			forgetStandby('shop', s.db);
			await restart.free();
			expect((await deploy).status).toBe('failed');
			expect(keptStandbys(s.db)).toEqual({});
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('is remembered by a panel that starts anew', async () => {
			const s = await dead();
			await routeApp('shop', null, () => Promise.resolve());
			releasePort('shop', testDb());
			expect(resumeStandbys(s.db)).toBe(1);
			expect(standbyPort('shop')).toBe(3999);
			expect(setAsidePorts()).toEqual([{ id: 'shop', port: 3999 }]);
			s.own.fetch = okFetch;
			await tend(s);
			await tend(s);
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('stays through the next deploy that fails, and ends with one that works', async () => {
			const s = await dead();
			s.order.length = 0;
			expect((await s.run({ fetch: s.f })).status).toBe('failed');
			// nothing is tried beside it, and the visitors never leave it
			expect(s.order.filter((o) => o.startsWith('route') || o.includes('standby'))).toEqual([]);
			s.own.fetch = okFetch;
			expect((await s.run({ fetch: s.f })).status).toBe('ok');
			expect(s.order.slice(-2)).toEqual(['route own', 'delete app-shop:atc-standby']);
			expect(standbyPort('shop')).toBeUndefined();
		});

		it('goes when it is no longer there itself, or its app is not', async () => {
			const s = await dead();
			const call = s.agent.call.bind(s.agent) as (...a: unknown[]) => Promise<unknown>;
			const gone = ((op: string, ...a: unknown[]) =>
				op === 'pm2.describe' ? Promise.resolve({ processes: [] }) : call(op, ...a)) as never;
			await tend(s, { agent: { call: gone } });
			expect(standbyPort('shop')).toBeUndefined();
			const other = await dead();
			other.db.delete(app).run();
			await tend(other);
			expect(standbyPort('shop')).toBeUndefined();
		});
	}, 60_000);

	it('starts in place when its port cannot be closed like the one of the app', async () => {
		const { order, lines, run } = setup();
		expect((await run({ guard: () => Promise.resolve('the firewall is off') })).status).toBe('ok');
		expect(order).toEqual(['start app-shop']);
		expect(lines.some((l) => l.includes('the firewall is off'))).toBe(true);
		expect(setAsidePorts()).toEqual([]);
	});

	it.each([
		[
			'another program',
			{ listening: 1, strangers: ['app-other'] },
			'not the app (account app-other)'
		],
		// regression: one of the app beside it, or an answer nobody could check, passed for the app
		['another program beside the app', { listening: 2, strangers: ['app-shop'] }, 'is not the app'],
		['nobody', { listening: 0, strangers: [] }, 'no program listens on port 3999'],
		['somebody the agent cannot tell', null, 'the agent is away']
	])('does not take the answer of %s on its port for the app', async (_, holds, said) => {
		const { agent, order, run } = setup();
		const call = agent.call.bind(agent) as (...a: unknown[]) => Promise<unknown>;
		agent.call = ((op: string, ...a: unknown[]) =>
			op !== 'net.listener'
				? call(op, ...a)
				: holds
					? Promise.resolve(holds)
					: Promise.reject(new Error('the agent is away'))) as never;
		const out = await run();
		expect(out.status).toBe('failed');
		expect(out.error).toContain(said);
		expect(order).not.toContain('route 3999');
	});

	it('gives several apps deployed at once a port each and mixes nothing up', async () => {
		const worlds = ['One', 'Two', 'Three'].map((name) => {
			const db = testDb();
			const id = name.toLowerCase();
			const input = { name, source: { kind: 'archive' }, script: 'index.js', healthPath: '/' };
			createApp(appInput.parse(input), db);
			setCurrentRelease(id, `/srv/apps/${id}/releases/old`, db);
			setZeroDowntime(id, true, db);
			return { db, id, ...fakeAgent({ running: [`app-${id}`] }) };
		});
		const routed: string[] = [];
		const outs = await Promise.all(
			worlds.map(({ db, id, agent }) =>
				runDeploy(
					getApp(id, db)!,
					{ kind: 'archive', actor: 'admin', archivePath: `/srv/apps/${id}/uploads/a.zip` },
					{
						...{ agent, db, fetch: okFetch, arch: 'x64', nodeExec: '/opt/node' },
						...{ settleMs: 0, drainMs: 0, guard: () => Promise.resolve(null) },
						freePort: (to) => reservePort(to, db),
						route: (to, port) =>
							routeApp(to, port, () => Promise.resolve(routed.push(`${to} ${port ?? 'own'}`)))
					}
				)
			)
		);
		expect(outs.map((o) => o.status)).toEqual(['ok', 'ok', 'ok']);
		const ports = worlds.map(({ id, calls }) => {
			const beside = calls.find(
				(c) => c.op === 'pm2.start' && (c.params as { name: string }).name.endsWith('standby')
			)!.params as { env: { PORT: string } };
			expect(routed.filter((r) => r.startsWith(`${id} `))).toEqual([
				`${id} ${beside.env.PORT}`,
				`${id} own`
			]);
			return beside.env.PORT;
		});
		expect(new Set(ports).size).toBe(3);
		expect(setAsidePorts()).toEqual([]);
	});
});
