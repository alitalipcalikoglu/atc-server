import { archiveBase, archiveKind } from './shared/archive.js';
import { describe, expect, it } from 'vitest';
import {
	relativeTime,
	breadcrumbs,
	filesHref,
	formatMode,
	joinPath,
	normalizePath,
	parentPath,
	parseOctal,
	sortEntries,
	uploadHref,
	breadcrumbsFrom,
	confinePath
} from './files.js';

describe('file manager paths', () => {
	it('joins, splits and normalizes', () => {
		expect(joinPath('/', 'a')).toBe('/a');
		expect(joinPath('/srv', 'a b')).toBe('/srv/a b');
		expect(parentPath('/srv/a')).toBe('/srv');
		expect(parentPath('/srv')).toBe('/');
		expect(normalizePath('/srv//a/')).toBe('/srv/a');
		expect(normalizePath('/')).toBe('/');
	});
	it('builds breadcrumbs from the root', () => {
		expect(breadcrumbs('/srv/www')).toEqual([
			{ name: '/', path: '/' },
			{ name: 'srv', path: '/srv' },
			{ name: 'www', path: '/srv/www' }
		]);
		expect(breadcrumbs('/')).toHaveLength(1);
	});
	it('leaves defaults out of listing links', () => {
		expect(filesHref('/')).toBe('/files');
		expect(filesHref('/srv', { hidden: false, sort: 'size', order: 'desc', page: 2 })).toBe(
			'/files?path=%2Fsrv&hidden=0&sort=size&order=desc&page=2'
		);
		expect(uploadHref('/srv/a b.txt', true)).toBe(
			'/api/files/upload?path=%2Fsrv%2Fa%20b.txt&overwrite=1'
		);
		expect(uploadHref('/srv/a', false)).toBe('/api/files/upload?path=%2Fsrv%2Fa');
	});
});

describe('file manager modes and archives', () => {
	it('formats permission bits', () => {
		expect(formatMode(0o755)).toBe('rwxr-xr-x');
		expect(formatMode(0o644)).toBe('rw-r--r--');
		expect(formatMode(0o4755)).toBe('rwsr-xr-x');
		expect(formatMode(0o1777)).toBe('rwxrwxrwt');
		expect(formatMode(0o1666)).toBe('rw-rw-rwT');
	});
	it('parses octal modes strictly', () => {
		expect(parseOctal('755')).toBe(0o755);
		expect(parseOctal('0644')).toBe(0o644);
		expect(parseOctal('789')).toBeNull();
		expect(parseOctal('75')).toBeNull();
	});
	it('recognises archives', () => {
		expect(archiveKind('a.ZIP')).toBe('zip');
		expect(archiveKind('a.tar.gz')).toBe('tar');
		expect(archiveKind('a.tgz')).toBe('tar');
		// audit 2026-12-26: the agent opened these, the page did not offer it
		for (const n of ['a.tar.xz', 'a.txz', 'a.tar.bz2', 'a.TBZ2', 'a.tar.zst']) {
			expect(archiveKind(n), n).toBe('tar');
			expect(archiveBase(n), n).toBe('a');
		}
		expect(archiveKind('a.xz')).toBeNull();
		expect(archiveKind('a.tar')).toBe('tar');
		expect(archiveKind('a.txt')).toBeNull();
		expect(archiveBase('site.tar.gz')).toBe('site');
	});
});

describe('file manager sorting', () => {
	const e = (name: string, type: string, size: number, mtime: string) => ({
		name,
		type,
		size,
		mtime
	});
	const list = [
		e('b.txt', 'file', 5, '2026-01-02'),
		e('a.txt', 'file', 9, '2026-01-01'),
		e('zdir', 'dir', 4096, '2026-01-03')
	];
	it('keeps directories first whatever the key', () => {
		expect(sortEntries(list, 'name', 'asc').map((x) => x.name)).toEqual(['zdir', 'a.txt', 'b.txt']);
		expect(sortEntries(list, 'name', 'desc').map((x) => x.name)).toEqual([
			'zdir',
			'b.txt',
			'a.txt'
		]);
		expect(sortEntries(list, 'size', 'desc').map((x) => x.name)).toEqual([
			'zdir',
			'a.txt',
			'b.txt'
		]);
		expect(sortEntries(list, 'mtime', 'asc').map((x) => x.name)).toEqual([
			'zdir',
			'a.txt',
			'b.txt'
		]);
	});
});

describe('embedded file manager', () => {
	it('keeps a path inside its root', () => {
		expect(confinePath('/srv/apps/shop', '/srv/apps/shop/releases')).toBe(
			'/srv/apps/shop/releases'
		);
		expect(confinePath('/srv/apps/shop', '/srv/apps/shop')).toBe('/srv/apps/shop');
		expect(confinePath('/srv/apps/shop', '/srv/apps/shop-2')).toBe('/srv/apps/shop');
		expect(confinePath('/srv/apps/shop', '/etc')).toBe('/srv/apps/shop');
		expect(confinePath('/', '/etc')).toBe('/etc');
	});
	it('starts the breadcrumb at the root', () => {
		expect(breadcrumbsFrom('/srv/apps/shop', '/srv/apps/shop/releases/1')).toEqual([
			{ name: 'shop', path: '/srv/apps/shop' },
			{ name: 'releases', path: '/srv/apps/shop/releases' },
			{ name: '1', path: '/srv/apps/shop/releases/1' }
		]);
		expect(breadcrumbsFrom('/', '/etc')).toEqual([
			{ name: '/', path: '/' },
			{ name: 'etc', path: '/etc' }
		]);
	});
	it('builds listing links for another page', () => {
		expect(filesHref('/srv/apps/shop', { hidden: false }, '/apps/shop?tab=files')).toBe(
			'/apps/shop?tab=files&path=%2Fsrv%2Fapps%2Fshop&hidden=0'
		);
		expect(filesHref('/', {}, '/apps/shop?tab=files')).toBe('/apps/shop?tab=files');
	});
});

// regression: a file made after the page opened read "in 2 minutes": its time was told against a
// browser time taken once on mount, and a server clock ahead of the browser did the same
describe('file times', () => {
	const now = Date.parse('2026-12-20T10:00:00.000Z');
	it('never tells a file time as in the future', () => {
		expect(relativeTime('2026-12-20T10:02:00.000Z', now)).toBe(
			relativeTime('2026-12-20T10:00:00.000Z', now)
		);
		expect(relativeTime('2026-12-20T09:57:00.000Z', now)).not.toBe(
			relativeTime('2026-12-20T10:00:00.000Z', now)
		);
	});
});
