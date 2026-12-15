import { describe, expect, it } from 'vitest';
import {
	agentSortFor,
	defaultOrder,
	elapsedSeconds,
	shortCommand,
	sortProcesses
} from './processes.js';

const row = (pid: number, over: Partial<Parameters<typeof sortProcesses>[0][number]> = {}) => ({
	pid,
	user: 'root',
	cpuPct: 0,
	memPct: 0,
	rssBytes: 0,
	elapsed: '00:10',
	command: 'node',
	...over
});

describe('process table helpers', () => {
	it('parses ps elapsed forms', () => {
		expect(elapsedSeconds('00:10')).toBe(10);
		expect(elapsedSeconds('01:02:03')).toBe(3723);
		expect(elapsedSeconds('2-00:00:01')).toBe(172801);
	});

	it('sorts by every column in both orders with pid as the tie breaker', () => {
		const rows = [
			row(30, {
				cpuPct: 5,
				memPct: 1,
				rssBytes: 10,
				user: 'www',
				elapsed: '01:00',
				command: 'caddy'
			}),
			row(10, {
				cpuPct: 5,
				memPct: 3,
				rssBytes: 30,
				user: 'atc',
				elapsed: '00:30',
				command: 'node'
			}),
			row(20, {
				cpuPct: 9,
				memPct: 2,
				rssBytes: 20,
				user: 'root',
				elapsed: '1-00:00:00',
				command: 'ffmpeg'
			})
		];
		const ids = (sort: Parameters<typeof sortProcesses>[1], order: 'asc' | 'desc') =>
			sortProcesses(rows, sort, order).map((r) => r.pid);
		expect(ids('cpu', 'desc')).toEqual([20, 10, 30]);
		expect(ids('cpu', 'asc')).toEqual([10, 30, 20]);
		expect(ids('mem', 'desc')).toEqual([10, 20, 30]);
		expect(ids('rss', 'asc')).toEqual([30, 20, 10]);
		expect(ids('user', 'asc')).toEqual([10, 20, 30]);
		expect(ids('elapsed', 'desc')).toEqual([20, 30, 10]);
		expect(ids('command', 'asc')).toEqual([30, 20, 10]);
		expect(ids('pid', 'asc')).toEqual([10, 20, 30]);
	});

	it('maps columns to the agent ranking and a default order', () => {
		expect(agentSortFor('rss')).toBe('mem');
		expect(agentSortFor('user')).toBe('cpu');
		expect(defaultOrder('cpu')).toBe('desc');
		expect(defaultOrder('command')).toBe('asc');
	});

	it('shortens long commands to ten characters and an ellipsis', () => {
		expect(shortCommand('node')).toBe('node');
		expect(shortCommand('/srv/apps/shop/server.js')).toBe('/srv/apps/…');
		expect(shortCommand('0123456789')).toBe('0123456789');
	});
});
