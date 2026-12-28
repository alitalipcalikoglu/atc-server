import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { holdMemory, mostByAccount, mostOf, noteKills } from './app-memory.ts';
import { pm2Launch } from './cluster.ts';
import type { MemoryEnd } from './memory-watch.ts';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
let group = '';
beforeEach(() => {
	group = mkdtempSync(join(tmpdir(), 'atc-memory-'));
});
afterEach(() => rmSync(group, { recursive: true, force: true }));

const php = (...more: string[]) => ({
	args: ['/opt/atc-server/current/install/php-server.sh', '8.5', '.', '/x/.php', ...more]
});

it('leaves room over the limit, so that the restart comes first', () => {
	expect(mostOf({ max_memory_restart: 300 * MB })).toBe(450 * MB);
	expect(mostOf({ max_memory_restart: 64 * MB })).toBe(128 * MB);
	expect(mostOf({ max_memory_restart: '300M' })).toBe(450 * MB);
	expect(mostOf({})).toBeNull();
});

it('counts the instances of an app and the one that takes over', () => {
	const { env, script } = pm2Launch({
		script: 'a.js',
		args: [],
		nodeArgs: [],
		execMode: 'cluster',
		instances: 2,
		maxMemoryRestart: '200M'
	} as unknown as Parameters<typeof pm2Launch>[0]);
	expect(mostOf({ ...env, pm_exec_path: script })).toBe(900 * MB);
});

it('takes what PHP may use at once for the limit of its app', () => {
	expect(mostOf(php('memory=256', 'children=5'))).toBe(1536 * MB);
	expect(mostOf({ ...php('memory=256', 'children=5'), max_memory_restart: 400 * MB })).toBe(
		600 * MB
	);
});

it('adds up what runs under one account, and never gives an app the whole server', () => {
	const of = (uid: number, mb?: number) => ({
		name: `app${uid}`,
		pm2_env: { uid, ...(mb ? { max_memory_restart: mb * MB } : {}) }
	});
	const most = mostByAccount([of(490, 200), of(490, 200), of(491), of(492, 9000), of(0)], 4 * GB);
	expect([...most].map(([uid, m]) => [uid, m.bytes])).toEqual([
		[490, 600 * MB],
		[491, Math.floor(4 * GB * 0.8)],
		[492, Math.floor(4 * GB * 0.8)]
	]);
});

it('writes the limit to the group, and tells once when the kernel ended something for it', async () => {
	mkdirSync(join(group, 'app-490'));
	const file = (name: string) => join(group, 'app-490', name);
	writeFileSync(file('memory.max'), 'max\n');
	writeFileSync(file('memory.events'), 'oom 0\noom_kill 0\n');
	// 491 has no group: it is stopped
	const held = [490, 491].map((uid) => ({
		name: `app${uid}`,
		pm2_env: { uid, max_memory_restart: 300 * MB }
	}));
	await holdMemory(held, group, 4 * GB);
	expect(readFileSync(file('memory.max'), 'utf8')).toBe(String(450 * MB));

	const told: MemoryEnd[] = [];
	const look = (at: number) => noteKills(group, (e) => told.push(e), at);
	await look(0);
	expect(told).toEqual([]);
	writeFileSync(file('memory.events'), 'oom 1\noom_kill 1\noom_group_kill 0\n');
	await look(10_000);
	await look(20_000);
	writeFileSync(file('memory.events'), 'oom 5\noom_kill 5\n');
	await look(30_000);
	expect(told).toMatchObject([{ name: 'app490', bytes: 450 * MB, ownLimit: true }]);
	writeFileSync(file('memory.events'), 'oom 6\noom_kill 6\n');
	await look(11 * 60_000);
	expect(told).toHaveLength(2);
});
