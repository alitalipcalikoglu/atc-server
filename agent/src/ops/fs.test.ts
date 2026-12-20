import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	archiveKind,
	checkEntries,
	expansionCap,
	isProtected,
	looksBinary,
	parseTarList,
	parseUnzipList,
	strayLinks,
	topFolder
} from './fs.ts';
import { absPath } from '../../../src/lib/shared/agent/ops.ts';

describe('fs helpers', () => {
	it('absPath accepts normalized absolute paths only', () => {
		expect(absPath.safeParse('/etc/hosts').success).toBe(true);
		for (const bad of ['etc/hosts', '/etc/../root', '/a/..', '/x\0y', ''])
			expect(absPath.safeParse(bad).success).toBe(false);
	});
	it('protects system roots and the panel dirs', () => {
		expect(isProtected('/')).toBe(true);
		expect(isProtected('/etc/')).toBe(true);
		expect(isProtected('/opt/atc-server')).toBe(true);
		expect(isProtected('/opt/atc-server/releases')).toBe(false);
		expect(isProtected('/srv/site')).toBe(false);
	});
	it('protects the default backup repository, its files and its parents', () => {
		for (const p of ['/var/backups/atc-restic', '/var/backups/atc-restic/data/00', '/var/backups'])
			expect(isProtected(p)).toBe(true);
		for (const p of ['/var/backups/atc-restic-old-1', '/var/backups/dpkg.status.0'])
			expect(isProtected(p)).toBe(false);
	});
	it('detects binaries by NUL bytes', () => {
		expect(looksBinary(Buffer.from('hello\n'))).toBe(false);
		expect(looksBinary(Buffer.from([104, 0, 105]))).toBe(true);
	});
	it('rejects zip-slip entries', () => {
		expect(() => checkEntries(['a/b.txt', 'c/'])).not.toThrow();
		for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x'])
			expect(() => checkEntries([bad])).toThrow(/escapes/);
	});
	it('computes the expansion cap and archive kinds', () => {
		expect(expansionCap(1000)).toBe(2 * 1024 ** 3);
		expect(expansionCap(100 * 1024 ** 3)).toBe(100 * 100 * 1024 ** 3);
		expect(archiveKind('site.tar.gz')).toBe('tar');
		expect(archiveKind('site.ZIP')).toBe('zip');
		expect(() => archiveKind('site.rar')).toThrow(/unsupported/);
	});
	it('parses unzip -l and tar -tvf listings', () => {
		const unzip =
			'Archive:  a.zip\n  Length      Date    Time    Name\n---------  ---------- -----   ----\n      100  2026-01-01 10:00   dir/\n     2048  2026-01-01 10:00   dir/file.txt\n---------                     -------\n     2148                     2 files\n';
		expect(parseUnzipList(unzip)).toEqual({ names: ['dir/', 'dir/file.txt'], bytes: 2148 });
		const tar =
			'drwxr-xr-x root/root         0 2026-01-01 10:00 dir/\n-rw-r--r-- root/root      2048 2026-01-01 10:00 dir/file.txt\nlrwxrwxrwx root/root         0 2026-01-01 10:00 dir/link -> file.txt\n';
		expect(parseTarList(tar)).toEqual({ names: ['dir/', 'dir/file.txt', 'dir/link'], bytes: 2048 });
	});
	it('finds a single top folder', () => {
		expect(topFolder(['site/', 'site/index.html', 'site/css/a.css'])).toBe('site');
		expect(topFolder(['a/x', 'b/y'])).toBeNull();
		expect(topFolder(['index.html'])).toBeNull();
	});
});

describe('links that lead out of a folder', () => {
	it('finds them however they are written, and leaves the others', async () => {
		const top = mkdtempSync(join(tmpdir(), 'stray-'));
		const root = join(top, 'release');
		mkdirSync(join(root, 'a/b'), { recursive: true });
		mkdirSync(join(root, '.git'));
		writeFileSync(join(top, 'secret'), 'x');
		writeFileSync(join(root, 'page.html'), 'x');
		writeFileSync(join(root, '.git/config'), 'x');
		const links = {
			abs: '/etc/passwd',
			'a/b/up': '../../../secret',
			'a/gone': '../../nothing',
			chain: 'a/b/up',
			repo: '.git/config',
			fine: 'page.html',
			'a/b/fine': '../../page.html',
			'a/dir': '../a/b',
			'a/missing': 'later.html',
			dots: '..fine'
		};
		for (const [path, target] of Object.entries(links)) symlinkSync(target, join(root, path));
		const found = await strayLinks(root, ['.git', '.env']);
		expect(found.map((l) => l.path).sort()).toEqual(['a/b/up', 'a/gone', 'abs', 'chain', 'repo']);
	});
});
