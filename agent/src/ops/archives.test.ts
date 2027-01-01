// regression: root opened an archive straight into its destination; a link waiting there
// under a name of the archive (`data -> /etc`, `data/x` in the archive) took the files to its end.
import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	truncateSync,
	unlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({ otherDisk: '' }));
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	return {
		...real,
		// a name that is on another disk cannot be moved to, only copied
		rename: (from: Parameters<typeof real.rename>[0], to: Parameters<typeof real.rename>[1]) =>
			host.otherDisk && String(to).endsWith(`/${host.otherDisk}`)
				? Promise.reject(Object.assign(new Error('EXDEV: cross-device link'), { code: 'EXDEV' }))
				: real.rename(from, to)
	};
});

import './archives.ts';
import { ArchiveListing, sweepExtracts } from './archives.ts';
import { callOp } from './op-call.ts';

let base = '';
let src = '';
let dest = '';
let outside = '';
beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), 'atc-archive-'));
	process.env.ATC_EXTRACT_NOTES = join(base, 'notes');
	[src, dest, outside] = [join(base, 'src'), join(base, 'dest'), join(base, 'outside')];
	for (const d of [src, dest, outside]) mkdirSync(d);
	host.otherDisk = '';
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const put = (rel: string, text: string) => {
	mkdirSync(join(src, rel, '..'), { recursive: true });
	writeFileSync(join(src, rel), text);
};
/** Packs the names below `src`, as they are written: no entry for a folder that is not named. */
function pack(kind: 'zip' | 'tar', names: string[]): string {
	const archive = join(base, kind === 'zip' ? 'a.zip' : 'a.tar.gz');
	if (kind === 'zip') execFileSync('zip', ['-q', '-y', archive, ...names], { cwd: src });
	else execFileSync('tar', ['-czf', archive, '--no-recursion', ...names], { cwd: src });
	return archive;
}
const tree = (dir: string, rel = ''): string[] =>
	readdirSync(join(dir, rel))
		.sort()
		.flatMap((n) => {
			const at = rel ? `${rel}/${n}` : n;
			const st = lstatSync(join(dir, at));
			if (st.isSymbolicLink()) return [`${at} -> ${readlinkSync(join(dir, at))}`];
			return st.isDirectory() ? [`${at}/`, ...tree(dir, at)] : [at];
		});
const extract = (archive: string, stripTop = false) =>
	callOp('fs.extract', { archive, dest, stripTop });

// the limit itself was tested, not that it is kept: without the line that refuses, all was green
it('refuses an archive that opens into more than it may, and writes nothing', async () => {
	const big = join(src, 'zeros');
	writeFileSync(big, '');
	truncateSync(big, 2 * 1024 ** 3 + 4096);
	const archive = join(base, 'bomb.tar.gz');
	execFileSync('tar', ['-S', '-czf', archive, 'zeros'], { cwd: src });
	expect(statSync(archive).size).toBeLessThan(1024 ** 2);
	await expect(extract(archive)).rejects.toMatchObject({ code: 'forbidden' });
	expect(tree(dest)).toEqual([]);
});

// regression: an app may write in its folder of releases; a link under the name of the next release, or
// in place of the folder itself, took root's extraction into a folder of the system
describe('opening an archive in a folder somebody else writes to', () => {
	const home = () => join(base, 'app');
	const to = () => join(home(), 'releases', '20270101-120000');
	const open = (stripTop = true) =>
		callOp('fs.extract', { archive: pack('tar', ['top/f']), dest: to(), stripTop, below: home() });
	beforeEach(() => {
		mkdirSync(home());
		put('top/f', 'text');
	});

	it('makes the folder, with the mode of any other', async () => {
		mkdirSync(join(home(), 'releases'));
		await expect(open()).resolves.toMatchObject({ ok: true });
		expect(tree(to())).toEqual(['f']);
		expect(statSync(to()).mode & 0o777).toBe(0o755);
	});
	it('refuses a link under the name of the new folder', async () => {
		mkdirSync(join(home(), 'releases'));
		symlinkSync(outside, to());
		await expect(open()).rejects.toMatchObject({ code: 'conflict' });
		expect(tree(outside)).toEqual([]);
	});
	it('refuses a link in place of a folder on the way', async () => {
		symlinkSync(outside, join(home(), 'releases'));
		await expect(open()).rejects.toMatchObject({ code: 'forbidden' });
		expect(tree(outside)).toEqual([]);
	});
});

describe.each(['zip', 'tar'] as const)('opening a %s archive', (kind) => {
	it('never writes through a link that waits in the destination', async () => {
		put('data/x.txt', 'from the archive');
		put('readme.txt', 'readme');
		symlinkSync(outside, join(dest, 'data'));
		// with and without an entry for the folder itself: tar replaced the link only with one
		for (const names of [
			['data/x.txt', 'readme.txt'],
			['data', 'data/x.txt', 'readme.txt']
		]) {
			const archive = pack(kind, names);
			await expect(extract(archive)).rejects.toMatchObject({
				code: 'conflict',
				message: 'data: a link in the destination, a folder in the archive'
			});
			expect(readdirSync(outside)).toEqual([]);
			// refused before anything was put in place, and nothing of the work is left
			expect(tree(dest)).toEqual([`data -> ${outside}`]);
			rmSync(archive);
		}
	});

	it('goes into the folders that are there and replaces files, links included', async () => {
		put('sub/new.txt', 'new');
		put('sub/deep/a.txt', 'deep');
		put('a.txt', 'fresh');
		put('pointer', 'a file now');
		put('only-new/b.txt', 'b');
		mkdirSync(join(dest, 'sub'));
		writeFileSync(join(dest, 'sub/old.txt'), 'old');
		writeFileSync(join(dest, 'a.txt'), 'stale');
		writeFileSync(join(outside, 'target'), 'not to be touched');
		symlinkSync(join(outside, 'target'), join(dest, 'pointer'));
		const r = await extract(
			pack(kind, ['sub/new.txt', 'sub/deep/a.txt', 'a.txt', 'pointer', 'only-new/b.txt'])
		);
		expect(r.entries).toBe(5);
		expect(tree(dest)).toEqual([
			'a.txt',
			'only-new/',
			'only-new/b.txt',
			'pointer',
			'sub/',
			'sub/deep/',
			'sub/deep/a.txt',
			'sub/new.txt',
			'sub/old.txt'
		]);
		expect(readFileSync(join(dest, 'a.txt'), 'utf8')).toBe('fresh');
		// the name was replaced, what the link pointed at stays as it was
		expect(readFileSync(join(dest, 'pointer'), 'utf8')).toBe('a file now');
		expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('not to be touched');
		expect(readFileSync(join(dest, 'sub/old.txt'), 'utf8')).toBe('old');
	});

	it('refuses a file where a folder is and a folder where a file is, before it moves anything', async () => {
		put('one', 'a file in the archive');
		put('two/x.txt', 'a folder in the archive');
		put('fine.txt', 'fine');
		mkdirSync(join(dest, 'one'));
		writeFileSync(join(dest, 'two'), 'a file in the destination');
		await expect(extract(pack(kind, ['fine.txt', 'one', 'two/x.txt']))).rejects.toMatchObject({
			code: 'conflict',
			detail: {
				clashes: [
					'one: a folder in the destination, a file in the archive',
					'two: a file in the destination, a folder in the archive'
				]
			}
		});
		expect(tree(dest)).toEqual(['one/', 'two']);
	});

	it('leaves the single folder at the top out when asked, and the rest of the destination alone', async () => {
		put('site-1.2/index.html', '<p>');
		put('site-1.2/css/a.css', 'a{}');
		writeFileSync(join(dest, 'kept.txt'), 'kept');
		await extract(pack(kind, ['site-1.2/index.html', 'site-1.2/css/a.css']), true);
		expect(tree(dest)).toEqual(['css/', 'css/a.css', 'index.html', 'kept.txt']);
		// not asked: the folder comes as it is
		rmSync(join(base, kind === 'zip' ? 'a.zip' : 'a.tar.gz'));
		await extract(pack(kind, ['site-1.2/index.html']));
		expect(tree(dest)).toContain('site-1.2/index.html');
	});

	it('copies what belongs onto another disk mounted below the destination', async () => {
		put('uploads/pic.bin', 'picture');
		put('uploads/more/b.bin', 'second');
		put('shot.bin', 'new shot');
		mkdirSync(join(dest, 'uploads'));
		writeFileSync(join(outside, 'target'), 'not to be touched');
		symlinkSync(join(outside, 'target'), join(dest, 'shot.bin'));
		for (const name of ['pic.bin', 'more', 'shot.bin']) {
			host.otherDisk = name;
			rmSync(join(base, kind === 'zip' ? 'a.zip' : 'a.tar.gz'), { force: true });
			await extract(
				pack(kind, name === 'shot.bin' ? ['shot.bin'] : ['uploads/pic.bin', 'uploads/more/b.bin'])
			);
		}
		expect(tree(dest)).toEqual([
			'shot.bin',
			'uploads/',
			'uploads/more/',
			'uploads/more/b.bin',
			'uploads/pic.bin'
		]);
		expect(readFileSync(join(dest, 'uploads/pic.bin'), 'utf8')).toBe('picture');
		expect(readFileSync(join(dest, 'shot.bin'), 'utf8')).toBe('new shot');
		expect(readFileSync(join(outside, 'target'), 'utf8')).toBe('not to be touched');
	});

	it('leaves nothing of its work behind when the archive is broken', async () => {
		put('a.txt', 'a'.repeat(50_000));
		const archive = pack(kind, ['a.txt']);
		const whole = readFileSync(archive);
		writeFileSync(archive, whole.subarray(0, Math.floor(whole.length / 2)));
		await expect(extract(archive)).rejects.toThrow();
		expect(tree(dest)).toEqual([]);
	});

	it('is done in a folder nobody else enters', async () => {
		put('a.txt', 'a');
		const seen: number[] = [];
		const archive = pack(kind, ['a.txt']);
		// the first folder of the work, looked at while the archive is listed and opened
		const watch = setInterval(() => {
			for (const n of readdirSync(dest)) {
				if (!n.startsWith('.atc-extract-')) continue;
				try {
					seen.push(statSync(join(dest, n)).mode & 0o777);
				} catch {
					// removed between the two looks
				}
			}
		}, 1);
		await extract(archive).finally(() => clearInterval(watch));
		for (const mode of seen) expect(mode).toBe(0o700);
		expect(tree(dest)).toEqual(['a.txt']);
	});
});

describe('what an agent that ended in the middle left', () => {
	it('is removed by the next one, and nothing else is', async () => {
		const notes = join(base, 'notes');
		mkdirSync(notes);
		const left = '.atc-extract-0123456789ab';
		mkdirSync(join(dest, left, 'x', 'half'), { recursive: true, mode: 0o700 });
		writeFileSync(join(dest, left, 'x', 'half', 'a.bin'), 'half an archive');
		writeFileSync(join(notes, left), dest);
		// a folder somebody else put under such a name is open to others: not the work's
		const foreign = '.atc-extract-ba9876543210';
		mkdirSync(join(dest, foreign), { mode: 0o755 });
		writeFileSync(join(notes, foreign), dest);
		// a link there is not followed, a note that names no such folder is dropped
		const linked = '.atc-extract-aaaaaaaaaaaa';
		symlinkSync(outside, join(dest, linked));
		writeFileSync(join(outside, 'kept'), 'kept');
		writeFileSync(join(notes, linked), dest);
		writeFileSync(join(notes, 'not-a-name'), dest);
		writeFileSync(join(notes, '.atc-extract-bbbbbbbbbbbb'), join(base, 'gone'));
		expect(await sweepExtracts()).toBe(1);
		expect(tree(dest)).toEqual([`${linked} -> ${outside}`, `${foreign}/`]);
		expect(readdirSync(outside)).toEqual(['kept']);
		expect(readdirSync(notes)).toEqual([]);
	});

	it('is written down while an archive is opened and crossed out after it', async () => {
		put('a.txt', 'a');
		await extract(pack('tar', ['a.txt']));
		expect(readdirSync(join(base, 'notes'))).toEqual([]);
	});
});

describe('the listing of an archive', () => {
	const many = (count: number, extra: string[] = []): string => {
		const archive = join(base, 'many.tar');
		execFileSync('python3', [
			'-I',
			'-c',
			[
				'import sys, tarfile',
				't = tarfile.open(sys.argv[1], "w")',
				'for i in range(int(sys.argv[2])):',
				'    t.addfile(tarfile.TarInfo("site/node_modules/pkg-%d/index.js" % i))',
				'for name in sys.argv[3:]:',
				'    t.addfile(tarfile.TarInfo(name))',
				't.close()'
			].join('\n'),
			archive,
			String(count),
			...extra
		]);
		return archive;
	};

	// regression: the listing was collected whole in the agent and taken apart in one go
	it('is read as it comes: other work goes on while an archive of many entries is looked at', async () => {
		const archive = many(8000);
		let last = performance.now();
		let longest = 0;
		const beat = setInterval(() => {
			const now = performance.now();
			longest = Math.max(longest, now - last);
			last = now;
		}, 5);
		const progress: { entries: number; total: number }[] = [];
		try {
			const r = await callOp('fs.extract', { archive, dest, stripTop: true }, (event, data) => {
				if (event === 'progress') progress.push(data as { entries: number; total: number });
			});
			expect(r).toMatchObject({ ok: true, entries: 8000, bytes: 0 });
		} finally {
			clearInterval(beat);
		}
		expect(progress[0]).toEqual({ entries: 0, total: 8000 });
		expect(progress.at(-1)).toEqual({ entries: 8000, total: 8000 });
		// the single folder at the top was found without keeping a name
		expect(readdirSync(dest)).toEqual(['node_modules']);
		expect(readdirSync(join(dest, 'node_modules')).length).toBe(8000);
		expect(longest).toBeLessThan(500);
	});

	it('ends at a name that would leave the destination, and nothing is opened', async () => {
		const archive = many(50, ['site/../../outside/x']);
		await expect(extract(archive)).rejects.toMatchObject({
			code: 'forbidden',
			message: expect.stringContaining('site/../../outside/x') as string
		});
		expect(readdirSync(dest)).toEqual([]);
		expect(readdirSync(outside)).toEqual([]);
	});

	it('says what the program said about a file that is no archive', async () => {
		const archive = join(base, 'broken.tar.gz');
		writeFileSync(archive, 'this is not an archive');
		await expect(extract(archive)).rejects.toMatchObject({
			code: 'exec_failed',
			message: 'tar exited with 2',
			detail: {
				code: 2,
				stderr: expect.stringMatching(/not look like a tar archive|not in gzip format/) as string
			}
		});
		expect(readdirSync(dest)).toEqual([]);
	});
});

// regression: the archive was opened by its name, and a link there was followed. Where it
// waits in a folder somebody else writes to, that account could put a link to an archive only root
// reads in its place and was handed the content
describe('the archive that is opened', () => {
	it('is never a link: what it leads to stays where it is', async () => {
		put('secret.txt', 'only for root');
		const real = pack('tar', ['secret.txt']);
		const hidden = join(outside, 'backup.tar.gz');
		renameSync(real, hidden);
		const link = join(base, 'upload.tar.gz');
		symlinkSync(hidden, link);
		await expect(extract(link)).rejects.toMatchObject({
			code: 'bad_request',
			message: `${link}: a link, not an archive`
		});
		expect(readdirSync(dest)).toEqual([]);
		// the same archive under its own name is opened as before
		await extract(hidden);
		expect(tree(dest)).toEqual(['secret.txt']);
	});

	it('is a file: a folder or a pipe of that name is refused at once', async () => {
		const folder = join(base, 'folder.zip');
		mkdirSync(folder);
		await expect(extract(folder)).rejects.toMatchObject({ code: 'bad_request' });
		const pipe = join(base, 'pipe.tar');
		execFileSync('mkfifo', [pipe]);
		const started = Date.now();
		await expect(extract(pipe)).rejects.toMatchObject({
			code: 'bad_request',
			message: `${pipe}: not a file`
		});
		expect(Date.now() - started).toBeLessThan(2000);
		await expect(extract(join(base, 'none.zip'))).rejects.toMatchObject({ code: 'not_found' });
	});

	it('is named as it was asked for when the program complains about it', async () => {
		const archive = join(base, 'broken.zip');
		writeFileSync(archive, 'this is not an archive');
		const failure = await extract(archive).then(
			() => null,
			(e: { message: string; detail?: { stderr?: string } }) => e
		);
		expect(failure?.message).not.toContain('/proc/');
	});
});

describe('the names of an archive', () => {
	// a zip whose names begin with `./` named `.` as its single top folder: the destination itself
	// was "moved up" and then removed with everything in it
	it('with `./` in front still leave the destination in place when the top folder is left out', async () => {
		const archive = join(base, 'dotted.zip');
		execFileSync('python3', [
			'-I',
			'-c',
			'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1], "w")\nz.writestr("./top/a.txt", "a")\nz.writestr("./top/sub/b.txt", "b")\nz.close()',
			archive
		]);
		writeFileSync(join(dest, 'kept.txt'), 'kept');
		await extract(archive, true);
		expect(existsSync(dest)).toBe(true);
		expect(tree(dest)).toEqual(['a.txt', 'kept.txt', 'sub/', 'sub/b.txt']);
		// tar names its members so whenever a folder is packed as `.`
		put('top/a.txt', 'a');
		const tarred = join(base, 'dotted.tar.gz');
		execFileSync('tar', ['-czf', tarred, '-C', src, '.']);
		rmSync(dest, { recursive: true });
		mkdirSync(dest);
		await extract(tarred, true);
		expect(tree(dest)).toEqual(['a.txt']);
	});
});

describe('packing', () => {
	const compress = (format: 'zip' | 'tar.gz', archive: string, names: string[]) =>
		callOp('fs.compress', { paths: names.map((n) => join(src, n)), archive, format });
	const inside = (archive: string) =>
		(archive.endsWith('zip')
			? execFileSync('unzip', ['-Z1', archive])
			: execFileSync('tar', ['-tzf', archive])
		)
			.toString()
			.split('\n')
			.filter(Boolean)
			.sort();

	it.each(['zip', 'tar.gz'] as const)('packs as %s and leaves nothing else', async (format) => {
		put('a/f', 'one');
		put('-n', 'two');
		const archive = join(src, `out.${format}`);
		const { size } = await compress(format, archive, ['a', '-n']);
		expect(size).toBe(statSync(archive).size);
		expect(inside(archive)).toEqual(['-n', 'a/', 'a/f']);
		expect(readdirSync(src).sort()).toEqual(['-n', 'a', `out.${format}`]);
	});

	it.each(['zip', 'tar.gz'] as const)('keeps its own folder out of a %s', async (format) => {
		put('a/f', 'one');
		const archive = join(src, `a/out.${format}`);
		await compress(format, archive, ['a']);
		expect(inside(archive)).toEqual(['a/', 'a/f']);
	});

	it('keeps links as links, modes, dates and empty folders in a zip', async () => {
		put('a/f', 'one');
		put('a/run.sh', 'two');
		chmodSync(join(src, 'a/run.sh'), 0o750);
		mkdirSync(join(src, 'a/empty'));
		linkSync(join(src, 'a/f'), join(src, 'a/same'));
		symlinkSync('/etc/passwd', join(src, 'a/link'));
		execFileSync('mkfifo', [join(src, 'a/pipe')]);
		utimesSync(join(src, 'a/f'), 0, 0);
		const archive = join(dest, 'out.zip');
		await compress('zip', archive, ['a']);
		execFileSync('unzip', ['-q', archive, '-d', outside]);
		expect(readdirSync(join(outside, 'a')).sort().join(' ')).toBe('empty f link run.sh same');
		expect(readlinkSync(join(outside, 'a/link'))).toBe('/etc/passwd');
		expect(readFileSync(join(outside, 'a/same'), 'utf8')).toBe('one');
		expect(statSync(join(outside, 'a/run.sh')).mode & 0o777).toBe(0o750);
		expect(statSync(join(outside, 'a/f')).mtime.getFullYear()).toBe(1980);
	});

	it('makes nothing when one of the names is not there', async () => {
		put('a/f', 'one');
		await expect(compress('zip', join(dest, 'b.zip'), ['a', 'gone'])).rejects.toMatchObject({
			code: 'exec_failed'
		});
		expect(readdirSync(dest)).toEqual([]);
	});

	// regression: the program that made a zip opened each file by its whole name, as root, and a
	// folder that became a link in between took it out of what was chosen
	it('follows no folder that becomes a link while it packs', async () => {
		for (let i = 0; i < 40; i++) put(`a/d/${i}`, 'own');
		for (let i = 0; i < 40; i++) writeFileSync(join(outside, String(i)), 'SECRET');
		const [folder, aside] = [join(src, 'a/d'), join(src, 'aside')];
		let going = true;
		const swap = (async () => {
			while (going) {
				renameSync(folder, aside);
				symlinkSync(outside, folder);
				await new Promise((r) => setImmediate(r));
				unlinkSync(folder);
				renameSync(aside, folder);
				await new Promise((r) => setImmediate(r));
			}
		})();
		try {
			for (let i = 0; i < 8; i++) {
				const archive = join(dest, `${i}.zip`);
				// (what is gone when its turn comes may end the packing: that is no leak)
				const made = await compress('zip', archive, ['a']).then(
					() => true,
					() => false
				);
				if (made) expect(execFileSync('unzip', ['-p', archive]).toString()).not.toContain('SECRET');
			}
		} finally {
			going = false;
			await swap;
		}
	});

	// regression: the archive was written by name, so a link that came to wait there took root's
	// writing to its end
	it('takes no name that is there, a link that leads nowhere included', async () => {
		put('a/f', 'one');
		const archive = join(dest, 'out.zip');
		symlinkSync(join(outside, 'target'), archive);
		await expect(compress('zip', archive, ['a'])).rejects.toMatchObject({ code: 'conflict' });
		expect(readdirSync(outside)).toEqual([]);
		expect(readdirSync(dest)).toEqual(['out.zip']);
	});
});

// regression: a line of the listing that was no file was passed over; root opened the device file in
// the archive and gave it to the app
describe('an archive with something that is no file', () => {
	it('is refused before anything of it is opened', async () => {
		put('readme.txt', 'readme');
		execFileSync('mkfifo', [join(src, 'pipe')]);
		await expect(extract(pack('tar', ['readme.txt', 'pipe']))).rejects.toMatchObject({
			code: 'forbidden',
			message: expect.stringContaining('other than files, folders and links') as string
		});
		expect(readdirSync(dest)).toEqual([]);
	});
	it('knows a device by its line, and files, links and odd names as what they are', () => {
		const strange = (l: string) => {
			const listing = new ArchiveListing('tar');
			return !listing.take(l) && listing.strange === l;
		};
		expect(strange('brw-rw-rw- 0/0             8,0 2026-12-28 10:00 disk')).toBe(true);
		expect(strange('crw-rw-rw- 0/0             1,3 2026-12-28 10:00 null')).toBe(true);
		expect(strange('something else')).toBe(true);
		expect(strange('hrw-r--r-- 0/0               0 2026-12-28 10:00 b link to a')).toBe(false);
		expect(strange('lrwxrwxrwx 0/0               0 2026-12-28 10:00 b -> a')).toBe(false);
		expect(strange('-rw-r--r-- 1000/1000        12 2026-12-28 10:00 bo\\305\\237.txt')).toBe(false);
	});
});
