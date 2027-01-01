import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	endInterruptedPause,
	endInterruptedStarts,
	liveCopied,
	pause,
	resetRestartTries,
	retryPausedNow
} from './backup-pause.js';
import { follow, resetJobs } from '#lib/server/platform/jobs.js';
import {
	claimDatabase,
	databaseJob,
	onAloneDone,
	restoreJobKind
} from '#lib/server/databases/holds.js';
import { createDatabase, databaseInput } from '#lib/server/databases/rows.js';
import { forgetStarted, noteStarted } from '#lib/server/databases/started-for-dump.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { fire, isOpen } from '#lib/server/notify/events.js';
import { notificationEvent } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { COMPOSE_LABEL, SERVICE_LABEL } from '#lib/docker.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import {
	containerKey,
	portKey,
	START_GRACE_MS,
	wasHeldStill
} from '#lib/server/platform/held-still.js';
import { testDb } from '#lib/server/db/db-testing.js';

describe('stopping apps for a backup', () => {
	afterEach(() => {
		resetRestartTries();
		vi.useRealTimers();
	});

	// regression: a stop answering after the time limit stayed stopped, and the loop went on stopping
	it('after the time limit nothing more stops, and a stop under way is undone', async () => {
		vi.useFakeTimers();
		const db = testDb();
		const calls: string[] = [];
		let release = () => {};
		const container = (name: string) => ({
			name,
			state: 'running',
			labels: { [COMPOSE_LABEL]: 'shop', [SERVICE_LABEL]: name.slice(5) }
		});
		const a = {
			call: (op: string, params: { id?: string; action?: string }) => {
				if (op === 'docker.containers')
					return Promise.resolve({ containers: [container('shop-web'), container('shop-worker')] });
				calls.push(`${params.action} ${params.id}`);
				// the first stop hangs past the limit
				if (params.action === 'stop' && params.id === 'shop-web')
					return new Promise<void>((done) => (release = done));
				return Promise.resolve();
			}
		} as unknown as AgentLike;
		const run = pause(
			{
				apps: [],
				docker: [{ kind: 'stack', name: 'shop', volumes: [], databases: [] }]
			},
			{ db, agent: a }
		);
		await vi.advanceTimersByTimeAsync(11 * 60_000);
		// the limit started everything again; it waits for the stop that is still answering
		expect(calls).toEqual(['stop shop-web']);
		release();
		const { end } = await run;
		const web = [containerKey('shop/web')];
		expect(wasHeldStill(web)).toBe(true);
		const ended = await end();
		// it has a while to answer again
		expect(wasHeldStill(web)).toBe(true);
		await vi.advanceTimersByTimeAsync(START_GRACE_MS + 1);
		expect(wasHeldStill(web)).toBe(false);
		expect(ended.cut).toBe(true);
		expect(calls).toEqual(['stop shop-web', 'start shop-web']);
	});

	// regression: Docker lists no ports for a container on the server's own network, and an address
	// on one of them was reported down while the backup held it
	it('keeps the checks of the ports of a container on the network of the server quiet', async () => {
		const db = testDb();
		createSite(
			siteInput.parse({
				...{ name: 'Shop', domains: 'shop.test', kind: 'container' },
				...{ container: 'shop/web', containerPort: 8099 }
			}),
			db
		);
		const web = {
			...{ name: 'shop-web', state: 'running', hostNetwork: true, ports: [] },
			labels: { [COMPOSE_LABEL]: 'shop', [SERVICE_LABEL]: 'web' }
		};
		const a = {
			call: (op: string) => Promise.resolve(op === 'docker.containers' ? { containers: [web] } : {})
		} as unknown as AgentLike;
		const { end } = await pause(
			{ apps: [], docker: [{ kind: 'stack', name: 'shop', volumes: [], databases: [] }] },
			{ db, agent: a }
		);
		expect(wasHeldStill([portKey(8099)])).toBe(true);
		await end();
	});

	// security review of 1.68.11: a container whose start the agent refuses must not be stopped for
	// the copy and then stay down
	// review: one started with --rm made the whole backup fail
	it.each([
		new AgentError('forbidden', 'a link out of the project'),
		new AgentError('conflict', 'not stopped', { reason: 'auto_remove' })
	])('leaves one running that could not be started again, and says so (%s)', async (refusal) => {
		const db = testDb();
		const calls: string[] = [];
		const a = {
			call: (op: string, params: { id?: string; action?: string; comesBack?: boolean }) => {
				if (op === 'docker.containers')
					return Promise.resolve({
						containers: ['shop-web', 'shop-worker'].map((name) => ({
							name,
							state: 'running',
							labels: { [COMPOSE_LABEL]: 'shop' }
						}))
					});
				calls.push(`${params.action} ${params.id}`);
				return params.comesBack && params.id === 'shop-web'
					? Promise.reject(refusal)
					: Promise.resolve();
			}
		} as unknown as AgentLike;
		const docker = [{ kind: 'stack' as const, name: 'shop', volumes: [], databases: [] }];
		const run = await pause({ apps: [], docker }, { db, agent: a });
		expect(run.cut()).toBe(true);
		expect(await run.end()).toMatchObject({ cut: false, failed: [] });
		expect(calls).toEqual(['stop shop-web', 'stop shop-worker', 'start shop-worker']);
	});

	// regression: what could not be started after a backup was tried again only at the next panel
	// start, and nobody was told
	it('tries again, longer and longer apart, tells once and says when all runs again', async () => {
		vi.useFakeTimers();
		const db = testDb();
		const starts: string[] = [];
		let refuse = 3;
		const a = {
			call: (op: string, params: { id?: string; action?: string }) => {
				if (op === 'docker.containers')
					return Promise.resolve({
						containers: [
							{ name: 'shop-web', state: 'running', labels: { [COMPOSE_LABEL]: 'shop' } }
						]
					});
				if (params.action !== 'start') return Promise.resolve();
				starts.push(params.id!);
				return refuse-- > 0 ? Promise.reject(new Error('no such image')) : Promise.resolve();
			}
		} as unknown as AgentLike;
		const { end } = await pause(
			{ apps: [], docker: [{ kind: 'stack', name: 'shop', volumes: [], databases: [] }] },
			{ db, agent: a }
		);
		expect((await end()).failed).toEqual(['shop-web']);
		const events = () =>
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => [e.kind, e.state]);
		expect(events()).toEqual([['backup.restart', 'firing']]);
		// 1 minute, then 2 more: still refused, still one alert
		await vi.advanceTimersByTimeAsync(60_000);
		expect(starts).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(119_000);
		expect(starts).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(starts).toHaveLength(3);
		expect(events()).toEqual([['backup.restart', 'firing']]);
		// 5 minutes later it starts: the alert is closed and nothing is left to start
		await vi.advanceTimersByTimeAsync(300_000);
		expect(starts).toHaveLength(4);
		expect(getSetting('backup_paused', db)).toBeUndefined();
		expect(events()).toEqual([['backup.restart', 'resolved']]);
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(starts).toHaveLength(4);
	});

	// regression: an app or container removed while it was on the list of what a backup
	// stopped was tried every hour for ever; the alert stayed and every backup ended incomplete
	it('lets go of what is no longer there, and closes the alert', async () => {
		const db = testDb();
		let removed = false;
		const a = {
			call: (op: string, params: { id?: string; name?: string; action?: string }) => {
				if (op === 'docker.containers')
					return Promise.resolve({
						containers: [
							{ name: 'shop-web', state: 'running', labels: { [COMPOSE_LABEL]: 'shop' } }
						]
					});
				if (params.action !== 'start') return Promise.resolve();
				return Promise.reject(
					removed ? new AgentError('not_found', 'no such container') : new Error('no such image')
				);
			}
		} as unknown as AgentLike;
		const { end } = await pause(
			{ apps: [], docker: [{ kind: 'stack', name: 'shop', volumes: [], databases: [] }] },
			{ db, agent: a }
		);
		expect((await end()).failed).toEqual(['shop-web']);
		expect(getSetting('backup_paused', db)?.containers).toEqual(['shop-web']);
		// the admin removes it
		removed = true;
		const lines: string[] = [];
		await retryPausedNow({ db, agent: a, emit: (l) => lines.push(l) });
		expect(getSetting('backup_paused', db)).toBeUndefined();
		expect(lines).toEqual(['shop-web is no longer there: nothing to start again']);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => [e.kind, e.state])
		).toEqual([['backup.restart', 'resolved']]);
		// nothing on the list: nothing is asked
		await retryPausedNow({ db, agent: a });
	});

	// regression: a database kept stopped was started for its dump; a panel that ended then
	// never stopped it, and with the restart rule of its container it ran for good
	it('stops at the start of the panel the databases the last run had started for a dump', async () => {
		const db = testDb();
		const stopped: string[] = [];
		const a = {
			call: (_op: string, params: { id: string; action: string }) => {
				if (params.id === 'atc-db-gone')
					return Promise.reject(new AgentError('not_found', 'no such container'));
				if (params.id === 'atc-db-stuck') return Promise.reject(new Error('docker is down'));
				stopped.push(`${params.action} ${params.id}`);
				return Promise.resolve({ ok: true });
			}
		} as unknown as AgentLike;
		expect(await endInterruptedStarts({ db, agent: a })).toEqual([]);
		await noteStarted('atc-db-shop', db);
		await noteStarted('atc-db-gone', db);
		await noteStarted('atc-db-shop', db);
		expect(getSetting('backup_started', db)).toEqual(['atc-db-shop', 'atc-db-gone']);
		forgetStarted('atc-db-gone', db);
		await noteStarted('atc-db-gone', db);
		await noteStarted('atc-db-stuck', db);
		expect(await endInterruptedStarts({ db, agent: a })).toEqual(['atc-db-stuck']);
		expect(stopped).toEqual(['stop atc-db-shop']);
		// regression: also what could not be stopped was forgotten
		expect(getSetting('backup_started', db)).toEqual(['atc-db-stuck']);
		// the one that still runs is told
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => [e.kind, e.key, e.state])
		).toEqual([['backup.restart', 'started', 'firing']]);
		// regression: nothing ever closed it
		forgetStarted('atc-db-stuck', db);
		await endInterruptedStarts({ db, agent: a });
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.state)
		).toEqual(['resolved']);
	});

	// regression: whether it had been told lived in memory, and after a restart of the panel the alert
	// stayed open although everything ran
	it('closes the alert an earlier run of the panel opened', async () => {
		const db = testDb();
		fire('backup.restart', 'pause', { severity: 'critical', title: 'x' }, { db });
		setSetting(
			'backup_paused',
			{ since: new Date().toISOString(), containers: ['web'], processes: [] },
			db
		);
		const a = { call: () => Promise.resolve({ ok: true }) } as unknown as AgentLike;
		await endInterruptedPause({ db, agent: a });
		expect(isOpen('backup.restart', 'pause', db)).toBe(false);
	});

	// regression: the next backup stopped it in the middle of a load its owner had started
	it('leaves a database alone that somebody works with, and tries it the next time', async () => {
		const db = testDb();
		const row = createDatabase(
			databaseInput.parse({ name: 'shop', engine: 'postgres', version: '17' }),
			db
		);
		const stopped: string[] = [];
		const a = {
			call: (_op: string, params: { id: string }) => (
				stopped.push(params.id),
				Promise.resolve({ ok: true })
			)
		} as unknown as AgentLike;
		await noteStarted(row.containerName, db);
		const free = claimDatabase(row.id, 'alone');
		expect(await endInterruptedStarts({ db, agent: a })).toEqual([]);
		expect(getSetting('backup_started', db)).toEqual([row.containerName]);
		expect(stopped).toEqual([]);
		free();
		await endInterruptedStarts({ db, agent: a });
		expect(stopped).toEqual([row.containerName]);
		expect(getSetting('backup_started', db)).toBeUndefined();
	});

	// regression: after a load that went well the database is in use, and the next backup stopped it
	it('hears of work somebody started that went well, and of no other', async () => {
		resetJobs();
		const heard: string[] = [];
		onAloneDone((id) => heard.push(id));
		const run = (id: string, mode: 'alone' | 'shared', work: () => Promise<object>) =>
			follow(databaseJob(id, mode, restoreJobKind(id), work), () => undefined);
		await run('load', 'alone', () => Promise.resolve({}));
		await run('dump', 'shared', () => Promise.resolve({}));
		await run('bad', 'alone', () => Promise.reject(new Error('no'))).catch(() => undefined);
		expect(heard).toEqual(['load']);
		onAloneDone(() => undefined);
	});

	// regression: the later try for what an earlier backup could not start read the same list a new
	// backup writes; it started the apps that backup had stopped on purpose, in the middle of its copy
	it('does not start what a running backup stopped', async () => {
		vi.useFakeTimers();
		const db = testDb();
		const calls: string[] = [];
		let refuse = true;
		const a = {
			call: (op: string, params: { id?: string; action?: string }) => {
				if (op === 'docker.containers')
					return Promise.resolve({
						containers: [
							{ name: 'shop-web', state: 'running', labels: { [COMPOSE_LABEL]: 'shop' } }
						]
					});
				calls.push(`${params.action} ${params.id}`);
				if (params.action === 'start' && refuse) return Promise.reject(new Error('no such image'));
				return Promise.resolve();
			}
		} as unknown as AgentLike;
		const targets = {
			apps: [],
			docker: [{ kind: 'stack' as const, name: 'shop', volumes: [], databases: [] }]
		};
		const first = await pause(targets, { db, agent: a });
		expect((await first.end()).failed).toEqual(['shop-web']);
		refuse = false;
		// the next backup stops it again before the later try is due
		const second = await pause(targets, { db, agent: a });
		calls.length = 0;
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(calls).toEqual([]);
		expect(getSetting('backup_paused', db)?.containers).toEqual(['shop-web']);
		expect((await second.end()).failed).toEqual([]);
		expect(calls).toEqual(['start shop-web']);
		expect(getSetting('backup_paused', db)).toBeUndefined();
	});
});

// regression: a database known only by its files is copied while it runs; the plan did not
// say which ones, so nobody knew what to put on the stop list
describe('databases copied as files while they run', () => {
	it('are named on the plan until they are stopped for the copy', () => {
		const db = testDb();
		expect(liveCopied([], db)).toEqual([]);
		const source = (kind: 'stack' | 'container', name: string, live?: string[]) => ({
			kind,
			name,
			volumes: [],
			databases: [],
			...(live ? { live } : {})
		});
		setSetting(
			'docker_sources_enc',
			encryptSecret(
				JSON.stringify([
					source('stack', 'shop', ['mongo']),
					source('stack', 'blog'),
					source('container', 'cache', ['cache'])
				])
			),
			db
		);
		expect(liveCopied([], db)).toEqual([
			{ name: 'shop', kind: 'stack', services: ['mongo'] },
			{ name: 'cache', kind: 'container', services: ['cache'] }
		]);
		expect(liveCopied(['stack:shop'], db)).toEqual([
			{ name: 'cache', kind: 'container', services: ['cache'] }
		]);
	});
});
