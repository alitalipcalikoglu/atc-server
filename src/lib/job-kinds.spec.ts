import { describe, expect, it } from 'vitest';
import { jobNext, showsPage } from './job-kinds.js';

describe('where a job that ended leads', () => {
	const path = (kind: string, result: unknown = null) => jobNext(kind, result)?.path;

	it('leads to what the job made', () => {
		expect(jobNext('backup.pull-dump', { databaseId: 'shop' })).toEqual({
			label: 'Yedeklere git',
			path: '/databases/shop?tab=dumps'
		});
		expect(path('backup.restore', { runId: 12 })).toBe('/backups/restores/12');
		expect(path('backup.run')).toBe('/backups?tab=snapshots');
		expect(path('backup.run', { repoIds: ['a1'] })).toBe('/backups?tab=snapshots&repo=a1');
		expect(path('backup.run', { repoIds: ['a1', 'b2'] })).toBe('/backups?tab=snapshots');
		expect(path('db.copy:shop-2', { ok: true })).toBe('/databases/shop-2');
		expect(path('deploy:app:blog')).toBe('/apps/blog');
		expect(path('deploy:stack:api')).toBe('/docker/apps/api');
		expect(path('docker.create:web', { ok: true, id: 'abc' })).toBe('/docker/abc');
		expect(path('files.copy', { to: '/srv/a b/notes.txt' })).toBe('/files?path=%2Fsrv%2Fa%20b');
		expect(path('files.extract', { to: '/srv/site' })).toBe('/files?path=%2Fsrv%2Fsite');
	});

	it('leads to the one thing a restore brought back', () => {
		const back = (kind: string, id: string) => path('backup.restore-item', { ok: true, kind, id });
		expect(back('app', 'blog')).toBe('/apps/blog');
		expect(back('site', 's1')).toBe('/sites/s1');
		expect(back('database', 'shop')).toBe('/databases/shop');
		expect(back('folder', '/srv/extra')).toBe('/files?path=%2Fsrv%2Fextra');
		expect(back('docker', 'stack:wiki')).toBe('/docker?tab=stacks');
		expect(back('docker', 'container:web')).toBe('/docker?tab=containers');
		expect(back('panel', 'plan')).toBeUndefined();
	});

	it('leads nowhere without a place, and for a result of an earlier release', () => {
		expect(jobNext('files.delete', { to: '/srv' })).toBeNull();
		expect(jobNext('backup.restore', { target: '/x' })).toBeNull();
		expect(jobNext('backup.pull-dump', null)).toBeNull();
		expect(jobNext('something.new', {})).toBeNull();
	});

	it('knows the page that is open already', () => {
		const now = 'http://panel.test/databases/shop?tab=dumps&page=2';
		expect(showsPage(now, '/databases/shop?tab=dumps')).toBe(true);
		expect(showsPage(now, '/databases/shop')).toBe(true);
		expect(showsPage(now, '/databases/shop?tab=data')).toBe(false);
		expect(showsPage(now, '/databases/other?tab=dumps')).toBe(false);
	});
});
