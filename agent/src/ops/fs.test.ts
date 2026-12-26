import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isProtected } from '../protected-paths.ts';
import { looksBinary, strayLinks, onItself } from './fs.ts';
import { archiveKind } from '../../../src/lib/shared/archive.ts';
import { ArchiveListing, escapes, expansionCap } from './archives.ts';
import { liveHeap } from '../../../src/lib/shared/node/full-gc.ts';

/** What the listing reader makes of the lines of `unzip -l` or `tar -tvf`. */
function listed(kind: 'zip' | 'tar', lines: readonly string[]) {
	const listing = new ArchiveListing(kind);
	const read = lines.every((line) => listing.take(line));
	return { entries: listing.entries, bytes: listing.bytes, top: listing.topFolder, read };
}
/** The same for bare names, as a tar listing would give them. */
const topOf = (names: readonly string[]): string | null =>
	listed(
		'tar',
		names.map((n) => `-rw-r--r-- root/root 1 2026-01-01 10:00 ${n}`)
	).top;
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
		for (const fine of ['a/b.txt', 'c/', 'a..b/c', '..a']) expect(escapes(fine)).toBe(false);
		for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', 'a/..'])
			expect(escapes(bad)).toBe(true);
		// the reading ends at the first such name, and says which it was
		const listing = new ArchiveListing('tar');
		const line = (name: string) => `-rw-r--r-- root/root 1 2026-01-01 10:00 ${name}`;
		expect(listing.take(line('a/b.txt'))).toBe(true);
		expect(listing.take(line('a/../../etc/cron.d/x'))).toBe(false);
		expect(listing.escaping).toBe('a/../../etc/cron.d/x');
		expect(listing.entries).toBe(1);
	});
	it('computes the expansion cap and archive kinds', () => {
		expect(expansionCap(1000)).toBe(2 * 1024 ** 3);
		expect(expansionCap(100 * 1024 ** 3)).toBe(100 * 100 * 1024 ** 3);
		expect(archiveKind('site.tar.gz')).toBe('tar');
		expect(archiveKind('site.ZIP')).toBe('zip');
		expect(archiveKind('site.rar')).toBeNull();
	});
	it('reads unzip -l and tar -tvf listings line by line', () => {
		const unzip = [
			'Archive:  a.zip',
			'  Length      Date    Time    Name',
			'---------  ---------- -----   ----',
			'      100  2026-01-01 10:00   dir/',
			'     2048  2026-01-01 10:00   dir/file.txt',
			'---------                     -------',
			'     2148                     2 files'
		];
		expect(listed('zip', unzip)).toEqual({ entries: 2, bytes: 2148, top: 'dir', read: true });
		const tar = [
			'drwxr-xr-x root/root         0 2026-01-01 10:00 dir/',
			'-rw-r--r-- root/root      2048 2026-01-01 10:00 dir/file.txt',
			'lrwxrwxrwx root/root         0 2026-01-01 10:00 dir/link -> file.txt',
			''
		];
		expect(listed('tar', tar)).toEqual({ entries: 3, bytes: 2048, top: 'dir', read: true });
	});
	it('finds a single top folder', () => {
		expect(topOf(['site/', 'site/index.html', 'site/css/a.css'])).toBe('site');
		expect(topOf(['a/x', 'b/y'])).toBeNull();
		expect(topOf(['index.html'])).toBeNull();
		// a folder alone holds nothing to move up, and neither does a file of that name
		expect(topOf(['site/'])).toBeNull();
		expect(topOf(['site', 'site/a'])).toBe('site');
		expect(topOf(['site/a', 'other'])).toBeNull();
		// names as they come out of an archive: `./a/b` is `a/b`, the folder itself none
		expect(topOf(['./', './top/', './top/a.txt', './/top/b'])).toBe('top');
		expect(topOf(['./', './top/a.txt', 'b', '.'])).toBeNull();
	});
	// audit 2026-12-23: the listing was held as one text and every name kept; half a million
	// entries came close to the agent's memory limit
	it('keeps no names: a listing of any length costs what its longest line does', () => {
		const listing = new ArchiveListing('tar');
		const before = liveHeap();
		for (let i = 0; i < 500_000; i++)
			listing.take(`-rw-r--r-- app/app 10 2026-01-01 10:00 site/node_modules/pkg-${i}/index.js`);
		expect(listing.entries).toBe(500_000);
		expect(listing.bytes).toBe(5_000_000);
		expect(listing.topFolder).toBe('site');
		expect(Object.values(listing).filter((v) => Array.isArray(v) || v instanceof Set)).toEqual([]);
		// the names alone were some thirty megabytes. After a full collection: what the lines of the
		// loop leave behind until the next one depends on how busy the machine is
		expect(liveHeap() - before).toBeLessThan(4 * 1024 * 1024);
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
					{ path: `${dir}/f`, ...params },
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
		mkdirSync(join(root, '.well-known'));
		writeFileSync(join(top, 'secret'), 'x');
		writeFileSync(join(root, 'page.html'), 'x');
		writeFileSync(join(root, '.git/config'), 'x');
		writeFileSync(join(root, '.env.local'), 'x');
		writeFileSync(join(root, '.well-known/security.txt'), 'x');
		const links = {
			abs: '/etc/passwd',
			'a/b/up': '../../../secret',
			'a/gone': '../../nothing',
			chain: 'a/b/up',
			repo: '.git/config',
			// audit 2026-12-23: only `.git` and `.env` counted as hidden
			'keys.txt': '.env.local',
			'a/b/keys': '../../.env.local',
			'security.txt': '.well-known/security.txt',
			fine: 'page.html',
			'a/b/fine': '../../page.html',
			'a/dir': '../a/b',
			'a/missing': 'later.html',
			dots: '..fine'
		};
		for (const [path, target] of Object.entries(links)) symlinkSync(target, join(root, path));
		const found = await strayLinks(root, true);
		expect(found.map((l) => l.path).sort()).toEqual(
			['a/b/keys', 'a/b/up', 'a/gone', 'abs', 'chain', 'dots', 'keys.txt', 'repo'].sort()
		);
		// any other folder: only what leaves it (`..fine` is a name, not the folder above)
		const out = await strayLinks(root, false);
		expect(out.map((l) => l.path).sort()).toEqual(['a/b/up', 'a/gone', 'abs', 'chain']);
	});
});
