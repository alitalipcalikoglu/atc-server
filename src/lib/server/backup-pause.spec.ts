import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb, MIGRATIONS_FOLDER, runMigrations } from './db/index.js';
import { liveCopied, pause, resetRestartTries } from './backup-pause.js';
import { encryptSecret } from './crypto.js';
import { getSetting, setSetting } from './settings.js';
import { notificationEvent } from './db/schema.js';
import type { AgentLike } from './agent/client.js';
import { COMPOSE_LABEL } from '#lib/docker.js';

describe('stopping apps for a backup', () => {
	afterEach(() => {
		resetRestartTries();
		vi.useRealTimers();
	});

	// regression: a stop answering after the time limit stayed stopped, and the loop went on stopping
	it('after the time limit nothing more stops, and a stop under way is undone', async () => {
		vi.useFakeTimers();
		const db = createDb(':memory:');
		runMigrations(db, MIGRATIONS_FOLDER);
		const calls: string[] = [];
		let release = () => {};
		const container = (name: string) => ({
			name,
			state: 'running',
			labels: { [COMPOSE_LABEL]: 'shop' }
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
		const ended = await end();
		expect(ended.cut).toBe(true);
		expect(calls).toEqual(['stop shop-web', 'start shop-web']);
	});

	// regression: what could not be started after a backup was tried again only at the next panel
	// start, and nobody was told
	it('tries again, longer and longer apart, tells once and says when all runs again', async () => {
		vi.useFakeTimers();
		const db = createDb(':memory:');
		runMigrations(db, MIGRATIONS_FOLDER);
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

	// regression: the later try for what an earlier backup could not start read the same list a new
	// backup writes; it started the apps that backup had stopped on purpose, in the middle of its copy
	it('does not start what a running backup stopped', async () => {
		vi.useFakeTimers();
		const db = createDb(':memory:');
		runMigrations(db, MIGRATIONS_FOLDER);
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

// audit 2026-12-23: a database known only by its files is copied while it runs; the plan did not
// say which ones, so nobody knew what to put on the stop list
describe('databases copied as files while they run', () => {
	it('are named on the plan until they are stopped for the copy', () => {
		const db = createDb(':memory:');
		runMigrations(db, MIGRATIONS_FOLDER);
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
