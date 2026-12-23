import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isProtected, looksBinary, strayLinks, onItself } from './fs.ts';
import {
	archiveKind,
	checkEntries,
	expansionCap,
	parseTarList,
	parseUnzipList,
	topFolder
} from './archives.ts';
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

// review (whole-project analysis): a download was sent whole, whoever read it and however slowly
describe('fs.download', () => {
	it('sends the piece asked for and says how big the file is', async () => {
		const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
		const { tmpdir } = await import('node:os');
		const { callOp } = await import('./op-call.ts');
		const dir = await mkdtemp(join(tmpdir(), 'fs-dl-'));
		try {
			const data = Buffer.from(Array.from({ length: 700_000 }, (_, i) => i % 251));
			await writeFile(`${dir}/f`, data);
			const read = async (params: Record<string, unknown>) => {
				const chunks: Buffer[] = [];
				const result = await callOp(
					'fs.download',
					{ path: `${dir}/f`, ...params } as never,
					(_e: string, d: unknown) =>
						void chunks.push(Buffer.from((d as { chunk: string }).chunk, 'base64'))
				);
				return { result, data: Buffer.concat(chunks) };
			};
			const piece = await read({ offset: 300_000, length: 300_000 });
			expect(piece.result).toMatchObject({ size: 300_000, total: 700_000 });
			expect(piece.data.equals(data.subarray(300_000, 600_000))).toBe(true);
			expect((await read({ offset: 600_000, length: 300_000 })).data.length).toBe(100_000);
			expect((await read({ offset: 700_000, length: 10 })).result).toMatchObject({ size: 0 });
			expect((await read({})).data.equals(data)).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

// review (whole-project analysis): root's chmod followed a link an app had put in its own folder
describe('mode and owner of a link', () => {
	it('change what the name is, never what a link there points at', async () => {
		const { mkdtemp, writeFile, symlink, stat, rm, chmod } = await import('node:fs/promises');
		const { tmpdir, userInfo } = await import('node:os');
		const { callOp } = await import('./op-call.ts');
		const dir = await mkdtemp(join(tmpdir(), 'fs-link-'));
		try {
			await writeFile(`${dir}/sudo`, 'x', { mode: 0o755 });
			await symlink(`${dir}/sudo`, `${dir}/link`);
			for (const recursive of [false, true])
				await expect(
					callOp('fs.chmod', { path: `${dir}/link`, mode: 0o700, recursive })
				).rejects.toMatchObject({ code: 'bad_request' });
			expect((await stat(`${dir}/sudo`)).mode & 0o777).toBe(0o755);
			await callOp('fs.chmod', { path: `${dir}/sudo`, mode: 0o640, recursive: false });
			expect((await stat(`${dir}/sudo`)).mode & 0o777).toBe(0o640);
			// the link itself gets the owner (here: the one it has), the file is not touched
			for (const recursive of [false, true])
				await callOp('fs.chown', { path: `${dir}/link`, user: userInfo().username, recursive });
			expect(await onItself(`${dir}/link`, (at) => chmod(at, 0o777))).toBe(false);
			expect((await stat(`${dir}/sudo`)).mode & 0o777).toBe(0o640);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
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
