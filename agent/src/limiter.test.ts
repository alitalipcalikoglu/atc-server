import { describe, expect, it } from 'vitest';
import {
	conflictsWithLeftovers,
	heavy,
	inLine,
	LEFTOVER_CONFLICTS,
	Limiter,
	RESTIC_READS
} from './limiter.ts';
import { ops, type OpName } from '../../src/lib/shared/agent/ops.ts';

// regression (user report): heavy reads ran all at once, and kept running after the panel gave up
describe('Limiter', () => {
	it('runs at most its limit, in order, and drops a cancelled waiter without running it', async () => {
		const l = new Limiter(2);
		const order: string[] = [];
		const gates: (() => void)[] = [];
		const job = (name: string) => () =>
			new Promise<string>((ok) => {
				order.push(name);
				gates.push(() => ok(name));
			});
		const ac = new AbortController();
		const a = l.run(job('a'));
		const b = l.run(job('b'));
		const c = l.run(job('c'), ac.signal);
		const d = l.run(job('d'));
		expect(l.active).toBe(2);
		expect(l.queued).toBe(2);
		ac.abort();
		await expect(c).rejects.toMatchObject({ code: 'cancelled' });
		gates[0]!();
		await a;
		await new Promise((r) => setTimeout(r, 0));
		expect(order).toEqual(['a', 'b', 'd']);
		gates[1]!();
		gates[2]!();
		expect(await Promise.all([b, d])).toEqual(['b', 'd']);
		expect(l.active).toBe(0);
	});

	it('refuses new work at once when the waiting line is full', async () => {
		const l = new Limiter(1, 1);
		let release = (): void => {};
		const first = l.run(() => new Promise<string>((r) => (release = () => r('a'))));
		const second = l.run(() => Promise.resolve('b'));
		await expect(l.run(() => Promise.resolve('c'))).rejects.toMatchObject({ code: 'busy' });
		release();
		expect(await Promise.all([first, second])).toEqual(['a', 'b']);
	});
});

// review: four restic processes at once beside everything else on a server of 1 GB
describe('inLine', () => {
	it('reads few repositories at once and leaves places for the other heavy ops', async () => {
		const { signal } = new AbortController();
		const opens: (() => void)[] = [];
		const reads = Array.from({ length: 5 }, () =>
			inLine('restic.stats', () => new Promise<void>((r) => opens.push(r)), signal)
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(opens).toHaveLength(RESTIC_READS);
		expect(heavy.active).toBe(RESTIC_READS);
		expect(await inLine('fs.du', () => Promise.resolve('du'), signal)).toBe('du');
		for (let i = 0; i < 5; i++) {
			opens.shift()!();
			await new Promise((r) => setTimeout(r, 0));
		}
		await Promise.all(reads);
		expect(heavy.active).toBe(0);
	});
});

// review: a rename or a small deletion went on under a worker the previous agent had left
describe('changes while old workers run', () => {
	const READS = [
		'stat',
		'realpath',
		'list',
		'read',
		'download',
		'du',
		'search',
		'strayLinks',
		'sync'
	];
	it('every file operation either only reads or is held back', () => {
		const files = (Object.keys(ops) as OpName[]).filter((op) => op.startsWith('fs.'));
		const open = files.filter((op) => !LEFTOVER_CONFLICTS.has(op)).map((op) => op.slice(3));
		// a chunk goes to a file of its own, which uploadBegin made
		expect(open.sort()).toEqual([...READS, 'uploadChunk'].sort());
	});

	// review: starting and stopping goes on, but the same operation also removes
	it('a container or an app may start and stop, not go', () => {
		const container = (action: string) =>
			conflictsWithLeftovers('docker.container.action', { id: 'web', action });
		expect(['start', 'stop', 'restart', 'kill'].some(container)).toBe(false);
		expect(container('remove')).toBe(true);
		expect(conflictsWithLeftovers('pm2.action', { name: 'a', action: 'restart' })).toBe(false);
		expect(conflictsWithLeftovers('pm2.action', { name: 'a', action: 'delete' })).toBe(true);
		expect(conflictsWithLeftovers('docker.container.rename', {})).toBe(true);
	});

	it('every Docker operation either only reads, adds, or is held back', () => {
		const docker = (Object.keys(ops) as OpName[]).filter((op) => op.startsWith('docker.'));
		const open = docker.filter((op) => !LEFTOVER_CONFLICTS.has(op)).map((op) => op.slice(7));
		expect(open.sort()).toEqual(
			[
				...['status', 'install', 'containers', 'container.inspect', 'container.action', 'stats'],
				...['logs', 'logs.follow', 'images', 'image.pull', 'image.tags', 'image.config'],
				...['image.updates', 'image.search', 'volumes', 'volume.create', 'networks'],
				...['network.create', 'network.ensure', 'registries.set', 'registry.check']
			].sort()
		);
	});
});
