import { tempDir } from '#lib/shared/temp-dir-testing.js';
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
	existsSync,
	copyFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { callOp } from './op-call.ts';
import { copyWhole, holdsWrites, noOwners, ONE_GO_MAX_MS } from './sqlite.ts';

const base = tempDir('atc-sqlite-');
let root = '';
let target = '';
let n = 0;
beforeEach(() => {
	root = join(base, `app${++n}`);
	target = join(base, `copies${n}`, 'backup/sqlite');
	mkdirSync(join(root, 'data'), { recursive: true });
});
const make = (path: string, rows: number, wal = true) => {
	const db = new DatabaseSync(path);
	if (wal) db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
	db.exec('CREATE TABLE t (v TEXT)');
	for (let i = 0; i < rows; i++) db.exec(`INSERT INTO t VALUES ('row ${i}')`);
	return db;
};
const count = (path: string) => {
	const db = new DatabaseSync(path);
	const r = db.prepare('SELECT count(*) AS n FROM t').get() as { n: number };
	db.close();
	return r.n;
};

// regression: the folder named was removed with all in it, wherever it was
describe('the folder the copies are put in', () => {
	it("is the panel's own folder for them and nothing else", async () => {
		const { assertCopiesTarget } = await import('./sqlite.ts');
		const kept = join(base, 'kept');
		mkdirSync(kept, { recursive: true });
		writeFileSync(join(kept, 'file'), 'x');
		for (const bad of [kept, '/srv', '/backup/sqlite', '/var/lib/atc-server'])
			await expect(
				callOp('sqlite.copies', { roots: [root], exclude: [], keep: [], target: bad })
			).rejects.toMatchObject({ code: 'forbidden' });
		expect(existsSync(join(kept, 'file'))).toBe(true);
		await expect(assertCopiesTarget(`${kept}/../kept/backup/sqlite`)).rejects.toMatchObject({
			code: 'forbidden'
		});
		// a file or a link in its place is not emptied either
		const odd = join(base, 'odd/backup');
		mkdirSync(odd, { recursive: true });
		symlinkSync(kept, join(odd, 'sqlite'));
		await expect(assertCopiesTarget(join(odd, 'sqlite'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		await expect(assertCopiesTarget('/var/lib/atc-server/backup/sqlite')).resolves.toBeUndefined();
	});
});

describe('copies of SQLite files', () => {
	// regression (analysis of 1.94.0): a database without a usual ending that had no log beside it at
	// that moment was copied while it was written to, and nobody heard of it
	it('finds one by what it begins with, also where it is the asked path itself', async () => {
		const path = join(root, 'data/store');
		make(path, 3, false).close();
		writeFileSync(join(root, 'data/text'), 'x'.repeat(1024));
		const copies = (roots: string[]) =>
			callOp('sqlite.copies', { roots, exclude: [], keep: [], target });
		expect((await copies([root])).files.map((f) => f.path)).toEqual([path]);
		expect((await copies([path])).files.map((f) => f.path)).toEqual([path]);
		expect(count(join(target, path))).toBe(3);
	});

	it('leaves out the modules of an app and not those of anything else', async () => {
		const live = join(root, 'releases/2');
		const own = join(live, 'node_modules/x/cache.db');
		const other = join(root, 'data/node_modules/x/data.db');
		for (const path of [own, other]) {
			mkdirSync(dirname(path), { recursive: true });
			make(path, 1, false).close();
		}
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [join(root, 'releases')],
			keep: [live],
			target
		});
		expect(files.map((f) => f.path)).toEqual([other]);
	});

	it.skipIf(process.getuid?.() === 0)('names a folder it cannot look into', async () => {
		const shut = join(root, 'data/shut');
		mkdirSync(shut, { mode: 0o000 });
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [],
			keep: [],
			target
		});
		chmodSync(shut, 0o700);
		expect(files).toEqual([
			{ path: shut, bytes: 0, error: expect.stringContaining('could not be looked into') as string }
		]);
	});

	it('copies a database in use whole, its log included, at its own path below the target', async () => {
		const path = join(root, 'data/app.db');
		const db = make(path, 50);
		// what a plain copy of the file would hold: the rows are still in the log
		copyFileSync(path, join(base, 'plain.db'));
		expect(() => count(join(base, 'plain.db'))).toThrow();

		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [],
			keep: [],
			target
		});
		expect(files).toEqual([{ path, bytes: expect.any(Number) as number }]);
		expect(count(join(target, path))).toBe(50);
		expect(existsSync(`${join(target, path)}-wal`)).toBe(false);
		db.close();
	});

	it('finds one without a known ending by its log, and leaves out what is no database', async () => {
		const db = make(join(root, 'data/state'), 1);
		writeFileSync(join(root, 'data/notes.db'), 'plain text');
		mkdirSync(join(root, 'node_modules/x'), { recursive: true });
		make(join(root, 'node_modules/x/cache.db'), 1).close();
		mkdirSync(join(root, 'releases/1'), { recursive: true });
		make(join(root, 'releases/1/old.db'), 1).close();
		mkdirSync(join(root, 'releases/2'));
		make(join(root, 'releases/2/live.db'), 1).close();
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [join(root, 'releases')],
			keep: [join(root, 'releases/2')],
			target
		});
		expect(files.map((f) => f.path).sort()).toEqual([
			join(root, 'data/state'),
			join(root, 'releases/2/live.db')
		]);
		db.close();
	});

	it('never follows a link out of the folder', async () => {
		const secret = join(base, `secret${n}.db`);
		make(secret, 1, false).close();
		symlinkSync(secret, join(root, 'data/app.db'));
		symlinkSync(base, join(root, 'all'));
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [],
			keep: [],
			target
		});
		expect(files).toEqual([]);
	});

	it('follows the folder it was asked for when that one is a link to another disk', async () => {
		make(join(root, 'data/app.db'), 4).close();
		const link = join(base, `link${n}`);
		symlinkSync(root, link);
		const { files } = await callOp('sqlite.copies', {
			roots: [link],
			exclude: [],
			keep: [],
			target
		});
		expect(files).toMatchObject([{ path: join(link, 'data/app.db') }]);
		expect(count(join(target, link, 'data/app.db'))).toBe(4);
	});

	it('says why a file could not be copied and goes on with the others', async () => {
		const db = make(join(root, 'data/a.db'), 3);
		// the header is right, the rest is not
		writeFileSync(
			join(root, 'data/b.db'),
			Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4096, 7)])
		);
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [],
			keep: [],
			target
		});
		expect(files.find((f) => f.path.endsWith('b.db'))?.error).toBeTruthy();
		expect(files.find((f) => f.path.endsWith('a.db'))?.error).toBeUndefined();
		expect(existsSync(join(target, root, 'data/b.db'))).toBe(false);
		db.close();
	});

	it('puts a copy in place of the torn file and takes its old log away', async () => {
		const path = join(root, 'data/app.db');
		const db = make(path, 20);
		await callOp('sqlite.copies', { roots: [root], exclude: [], keep: [], target });
		db.close();
		const restored = join(base, `restored${n}`);
		mkdirSync(join(restored, 'data'), { recursive: true });
		writeFileSync(join(restored, 'data/app.db'), 'torn');
		writeFileSync(join(restored, 'data/app.db-wal'), 'old log');
		const { files } = await callOp('sqlite.putBack', { from: join(target, root), to: restored });
		expect(files).toEqual([join(restored, 'data/app.db')]);
		expect(existsSync(join(restored, 'data/app.db-wal'))).toBe(false);
		expect(count(join(restored, 'data/app.db'))).toBe(20);
	});

	it('does not write through a folder that is a link in what was restored', async () => {
		const copy = join(target, 'data/app.db');
		mkdirSync(dirname(copy), { recursive: true });
		writeFileSync(copy, 'copy');
		const outside = join(base, `outside${n}`);
		mkdirSync(outside);
		writeFileSync(join(outside, 'app.db'), 'mine');
		const restored = join(base, `restored${n}`);
		mkdirSync(restored);
		symlinkSync(outside, join(restored, 'data'));
		const back = await callOp('sqlite.putBack', { from: target, to: restored });
		expect(back.files).toEqual([]);
		// regression: what was passed over is told, with why
		expect(back.skipped).toEqual([
			{
				path: join(restored, 'data/app.db'),
				reason: 'its folder is not there, or is not a plain folder'
			}
		]);
		expect(readFileSync(join(outside, 'app.db'), 'utf8')).toBe('mine');
	});

	// regression: a copy whose place held a folder or a link was passed over without a word,
	// and a database that could not be given to its owner stayed root's and counted as put back
	it('names a copy whose place holds something else, and lets only a disk without owners keep root', async () => {
		const copy = join(target, 'data/app.db');
		mkdirSync(dirname(copy), { recursive: true });
		writeFileSync(copy, 'copy');
		const restored = join(base, `restored${n}`);
		mkdirSync(join(restored, 'data/app.db'), { recursive: true });
		const back = await callOp('sqlite.putBack', { from: target, to: restored });
		expect(back.files).toEqual([]);
		expect(back.skipped).toEqual([
			{
				path: join(restored, 'data/app.db'),
				reason: 'something that is not a plain file is in its place'
			}
		]);
		const refused = (code: string) => Object.assign(new Error(code), { code });
		expect(noOwners(refused('EPERM'))).toBe(true);
		expect(noOwners(refused('ENOTSUP'))).toBe(true);
		expect(noOwners(refused('EIO'))).toBe(false);
		expect(noOwners(refused('EROFS'))).toBe(false);
	});

	it('copies a database that is written to all the time', async () => {
		const path = join(root, 'data/busy.db');
		const db = make(path, 10, false);
		db.exec(
			`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<20000) INSERT INTO t SELECT hex(randomblob(400)) FROM c`
		);
		let writing = true;
		const writer = (async () => {
			while (writing) {
				try {
					db.exec(`INSERT INTO t VALUES ('more')`);
				} catch {
					/* busy while the copy reads */
				}
				await new Promise((r) => setTimeout(r, 1));
			}
		})();
		const { files } = await callOp('sqlite.copies', {
			roots: [root],
			exclude: [],
			keep: [],
			target
		});
		writing = false;
		await writer;
		expect(files[0]?.error).toBeUndefined();
		const copy = new DatabaseSync(join(target, path));
		expect(copy.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
		copy.close();
		db.close();
	}, 60_000);
});

// regression: a copy in one go holds one read lock over all pages; with a rollback journal
// no write of the app ends until it is over, however big the file
describe('a copy in one go of a database that is written to all the time', () => {
	it('is made whatever its size when the journal is a write-ahead log: the app goes on writing', () => {
		expect(holdsWrites('wal', 10_000_000, 6000, 60_000)).toBeNull();
		expect(holdsWrites('WAL', 10_000_000, 6000, 60_000)).toBeNull();
	});
	it('is made with a rollback journal when it is over before a write gives up', () => {
		// 4000 pages, 12000 copied in 300 ms: 100 ms for one pass
		expect(holdsWrites('delete', 4000, 12_000, 300)).toBeNull();
		expect(holdsWrites('truncate', 80_000, 240_000, 6000)).toBeNull();
	});
	it('is not made when it would hold the writes for longer, and says for how long', () => {
		// 2.5 million pages (10 GB), 7.5 million copied in 90 s: 30 s for one pass
		expect(holdsWrites('delete', 2_500_000, 7_500_000, 90_000)).toBe(30_000);
		expect(holdsWrites('persist', 1000, 3000, 3 * ONE_GO_MAX_MS + 3)).toBeGreaterThan(
			ONE_GO_MAX_MS
		);
	});
	it('is made when nothing could be measured: the file is that small', () => {
		expect(holdsWrites('delete', 3, 0, 0)).toBeNull();
	});
});

// regression: a write that took fewer bytes than it was given (a disk close to full) was not
// noticed; the database put back was short, and the work said it went well
describe('a write that takes only part of what it is given', () => {
	const reader = (data: Buffer) => {
		let at = 0;
		return {
			read: (block: Buffer, _o: number, length: number) => {
				const n = data.copy(block, 0, at, Math.min(data.length, at + length));
				at += n;
				return Promise.resolve({ bytesRead: n, buffer: block });
			}
		} as never;
	};
	it('is gone on with until the whole file is in', async () => {
		const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
		const got: Buffer[] = [];
		const out = {
			// never more than 700 bytes at a time
			write: (block: Buffer, offset: number, length: number) => {
				const n = Math.min(700, length);
				got.push(Buffer.from(block.subarray(offset, offset + n)));
				return Promise.resolve({ bytesWritten: n, buffer: block });
			}
		} as never;
		expect(await copyWhole(reader(data), out)).toBe(5000);
		expect(Buffer.concat(got).equals(data)).toBe(true);
	});
	it('ends as a failure when the disk takes nothing more', async () => {
		const out = { write: () => Promise.resolve({ bytesWritten: 0 }) } as never;
		await expect(copyWhole(reader(Buffer.alloc(10)), out)).rejects.toThrow('took no more');
	});
});
