import { beforeEach, describe, expect, it, vi } from 'vitest';

const now = vi.hoisted(() => ({
	apps: [] as object[],
	processes: new Map<string, { status: string }>(),
	checks: [] as object[]
}));
vi.mock('#lib/server/apps/apps.js', () => ({ listApps: () => now.apps }));
vi.mock('#lib/server/apps/app-runtime.js', () => ({
	appProcesses: () => Promise.resolve(now.processes)
}));
vi.mock('#lib/server/uptime/checks.js', () => ({ listChecks: () => now.checks }));
vi.mock('#lib/server/backup/backup-runs.js', () => ({ lastBackup: () => undefined }));
vi.mock('#lib/server/db/index.js', () => ({ getDb: () => ({}) }));

const { hosted } = await import('./hosted.js');
const app = (id: string, expected = true) => ({
	id,
	name: id,
	processExpected: expected,
	currentRelease: '/srv/apps/x'
});

describe('what the home page says about the hosted things', () => {
	beforeEach(() => {
		now.apps = [];
		now.checks = [];
		now.processes = new Map();
	});
	it('names what should run and does not, not what was stopped by hand', async () => {
		now.apps = [app('blog'), app('shop'), app('old', false)];
		now.processes = new Map([['blog', { status: 'online' }]]);
		expect((await hosted(true)).apps).toEqual({
			running: 1,
			total: 3,
			down: { count: 1, names: ['shop'] }
		});
	});
	it('says nothing about apps it could not ask for', async () => {
		now.apps = [app('blog')];
		expect((await hosted(false)).apps).toBeNull();
	});
	it('counts the watched addresses that are on, and writes out three names', async () => {
		const down = (name: string) => ({
			name,
			url: '',
			enabled: true,
			targetOn: true,
			state: 'down'
		});
		now.checks = [
			...['a', 'b', 'c', 'd'].map(down),
			{ ...down('off'), enabled: false },
			{ ...down('up'), state: 'up' }
		];
		expect((await hosted(true)).watched).toEqual({
			total: 5,
			down: { count: 4, names: ['a', 'b', 'c'] }
		});
	});
});
