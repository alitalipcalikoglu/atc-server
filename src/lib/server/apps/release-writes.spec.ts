import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agent as realAgent, type AgentLike } from '#lib/server/agent/client.js';
import { agentHooks } from '#lib/server/agent/hooks.js';
import { pm2Name } from '#lib/server/apps/app-names.js';
import { createApp, getApp, setCurrentRelease, type AppRow } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { type Db } from '#lib/server/db/index.js';
import { app, deploy } from '#lib/server/db/schema.js';
import {
	endInterruptedPersists,
	groupWrites,
	persistWrite,
	releaseWrites,
	unmovedPaths,
	writesFindArgs
} from './release-writes.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { getSetting } from '#lib/server/settings.js';
import { testDb } from '#lib/server/db/db-testing.js';

const held: { db: unknown } = vi.hoisted(() => ({ db: null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => held.db
}));
// the real thing is asked here, not the stand-in of the browser tests
vi.mock('#lib/server/fake.js', () => ({ fake: () => false }));

describe('groupWrites', () => {
	it('groups new files by folder and merges sub-folders into their parent', () => {
		expect(
			groupWrites([
				'./public/uploads/a.png',
				'./public/uploads/2026/12/b.png',
				'./data/app.db',
				'./app.sqlite',
				'./app.sqlite-wal',
				'./app.sqlite-shm'
			])
		).toEqual([
			{ path: 'data', files: 1 },
			{ path: 'app.sqlite', files: 3 },
			{ path: 'public/uploads', files: 2 }
		]);
	});

	it('leaves out what is no path inside the release', () => {
		expect(groupWrites(['', './', '../etc/passwd'])).toEqual([]);
	});
});

describe('writesFindArgs', () => {
	it('finds what the app wrote, not what a rebuild or the package manager rewrote', () => {
		const root = mkdtempSync(join(tmpdir(), 'writes-'));
		try {
			const put = (path: string, old = false) => {
				const file = join(root, path);
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, 'x');
				if (old) utimesSync(file, new Date('2020-01-01'), new Date('2020-01-01'));
			};
			put('server.js', true);
			for (const p of [
				'public/uploads/a.png',
				'data/app.db-shm',
				'build/index.js',
				'dist/x.js',
				'src/lib/paraglide/messages.js',
				'package-lock.json',
				'node_modules/x/index.js',
				'.svelte-kit/output/x.js',
				'deep/build/report.txt'
			])
				put(p);
			mkdirSync(join(root, 'shared-target'));
			symlinkSync(join(root, 'shared-target'), join(root, 'kept'));
			put('shared-target/new.txt');
			const out = execFileSync('find', writesFindArgs('2021-01-01T00:00:00.000Z'), {
				cwd: root,
				encoding: 'utf8'
			});
			expect(out.split('\n').filter(Boolean).sort()).toEqual([
				'./data/app.db-shm',
				'./deep/build/report.txt',
				'./public/uploads/a.png',
				'./shared-target/new.txt'
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('what the running release holds', () => {
	const SINCE = '2026-12-20T10:00:00.000Z';
	let db: Db;
	let row: AppRow;
	/** The app's folder; the release is `releases/r1` in it. */
	let dir: string;
	let root: string;
	/** Runs the steps for real in the release folder, as the agent would. */
	const agent: AgentLike = {
		call: ((
			op: string,
			p: { cwd: string; steps: { name: string; cmd: string; args: string[]; okCodes: number[] }[] },
			o: { onEvent: (e: string, d: unknown) => void }
		) => {
			if (op !== 'job.runSteps') return Promise.reject(new Error(op));
			for (const step of p.steps) {
				const out = execFileSync(step.cmd, step.args, { cwd: p.cwd, encoding: 'utf8' });
				for (const line of out.split('\n').filter(Boolean))
					o.onEvent('log', { step: step.name, stream: 'out', line });
			}
			return Promise.resolve({ ok: true, steps: [] });
		}) as never
	};
	const put = (path: string, written: boolean) => {
		const file = join(root, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, 'x');
		const at = new Date(Date.parse(SINCE) + (written ? 3_600_000 : -3_600_000));
		utimesSync(file, at, at);
	};
	const keep = (paths: string[]) => {
		db.update(app)
			.set({ sharedPaths: JSON.stringify(paths) })
			.run();
		row = getApp(row.id, db)!;
	};
	beforeEach(() => {
		db = testDb();
		held.db = db;
		dir = mkdtempSync(join(tmpdir(), 'release-'));
		root = join(dir, 'releases/r1');
		mkdirSync(root, { recursive: true });
		row = createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), db);
		db.update(app).set({ dir }).run();
		db.insert(deploy)
			.values({
				targetKind: 'app',
				targetId: row.id,
				kind: 'archive',
				status: 'ok',
				actor: 'admin',
				startedAt: SINCE,
				finishedAt: SINCE,
				releaseDir: root
			})
			.run();
		setCurrentRelease(row.id, root, db);
		row = getApp(row.id, db)!;
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	// regression: a path named in the settings stayed a real folder in the running release, and
	// the files in it were left out of the warning because the name was on the list
	it('lists a kept path that was never moved, whenever its files were written', async () => {
		put('uploads/2026/photo.jpg', true);
		put('uploads/older.jpg', false);
		put('data/app.db', false);
		put('cache/tile.png', true);
		keep(['uploads', 'data/app.db', 'logs']);
		expect(await releaseWrites(row, { agent, db })).toEqual([
			{ path: 'uploads', files: 1, unmoved: true },
			{ path: 'data/app.db', files: 0, unmoved: true },
			{ path: 'cache', files: 1 }
		]);
	});

	// regression: every line of the listing made a copy of all the lines before it; a release
	// with very many new files kept the panel busy for minutes
	it('looks at the first files of a release that has very many new ones, and keeps no more', async () => {
		const many: AgentLike = {
			call: ((
				_op: string,
				p: { steps: { name: string }[] },
				o: { onEvent: (e: string, d: unknown) => void }
			) => {
				for (let i = 0; i < 300_000; i++)
					o.onEvent('log', { step: 'writes', stream: 'out', line: `./cache/${i % 50}/f${i}` });
				if (p.steps.some((s) => s.name === 'unmoved'))
					o.onEvent('log', { step: 'unmoved', stream: 'out', line: 'kept:uploads' });
				return Promise.resolve({ ok: true, steps: [] });
			}) as never
		};
		keep(['uploads']);
		const started = Date.now();
		const found = await releaseWrites(row, { agent: many, db });
		expect(Date.now() - started).toBeLessThan(2000);
		expect(found[0]).toEqual({ path: 'uploads', files: 0, unmoved: true });
		expect(found.slice(1).reduce((sum, g) => sum + g.files, 0)).toBe(2000);
	});

	it('lists nothing for kept paths that are links, with new files behind them', async () => {
		mkdirSync(join(dir, 'shared/uploads'), { recursive: true });
		writeFileSync(join(dir, 'shared/uploads/new.jpg'), 'x');
		symlinkSync(join(dir, 'shared/uploads'), join(root, 'uploads'));
		keep(['uploads']);
		expect(await releaseWrites(row, { agent, db })).toEqual([]);
	});

	it('names the paths the release holds files of its own for', async () => {
		put('uploads/photo.jpg', true);
		put('seeded/from-the-repository.txt', false);
		put('empty/.gitkeep', false);
		mkdirSync(join(dir, 'shared/behind'), { recursive: true });
		writeFileSync(join(dir, 'shared/behind/new.txt'), 'x');
		symlinkSync(join(dir, 'shared/behind'), join(root, 'linked'));
		const asked = ['uploads', 'seeded', 'empty', 'linked', 'missing'];
		// what the repository brought counts too: the kept copy would be seeded without it
		expect(await unmovedPaths(row, asked, { agent, db })).toEqual(['uploads', 'seeded']);
		expect(await unmovedPaths(row, [], { agent, db })).toEqual([]);
	});

	it('names nothing for an app that was never deployed, and says when it cannot look', async () => {
		const never: AgentLike = { call: () => Promise.reject(new Error('not asked')) };
		await expect(unmovedPaths(row, ['uploads'], { agent: never, db })).rejects.toThrow('not asked');
		setCurrentRelease(row.id, null, db);
		expect(await unmovedPaths(getApp(row.id, db)!, ['uploads'], { agent: never, db })).toEqual([]);
	});
	// regression: "keep this path" stopped the app and started it in a `finally`: a panel that
	// ended in between left it down, and an app that had been stopped before was started
	describe('keeping a path of a running release', () => {
		const quiet: AgentLike = {
			call: (() => Promise.resolve({ ok: true, steps: [] })) as never
		};
		const acts = () => {
			const done: string[] = [];
			const action = (_r: AppRow, a: 'stop' | 'restart') => {
				done.push(a);
				return Promise.resolve();
			};
			return { done, action };
		};
		const owed = () => getSetting('persist_restart', db) ?? [];

		it('starts an app that ran again, and leaves one that was stopped as it was', async () => {
			const ran = acts();
			await persistWrite(row, 'uploads', {
				db,
				agent: quiet,
				action: ran.action,
				running: () => Promise.resolve(true)
			});
			expect(ran.done).toEqual(['stop', 'restart']);
			expect(owed()).toEqual([]);
			const still = acts();
			await persistWrite(getApp(row.id, db)!, 'data', {
				db,
				agent: quiet,
				action: still.action,
				running: () => Promise.resolve(false)
			});
			expect(still.done).toEqual(['stop']);
			expect(owed()).toEqual([]);
		});

		// regression: the worst process answered for the app: beside a broken worker the web process was
		// stopped and not started again, and the page said done
		it('starts an app again of which a part ran', async () => {
			const processes = [
				{ name: pm2Name(row.id), status: 'online' },
				{ name: `${pm2Name(row.id)}:worker`, status: 'errored' }
			];
			const asked = vi.spyOn(realAgent, 'call').mockResolvedValue({ processes } as never);
			const ran = acts();
			await persistWrite(row, 'uploads', { db, agent: quiet, action: ran.action });
			expect(ran.done).toEqual(['stop', 'restart']);
			asked.mockRestore();
		});

		// regression: "not known" counted as running: an app stopped by hand was started again
		it('changes nothing when nobody can say whether the app runs', async () => {
			// (the list is kept for some seconds: as after a change)
			agentHooks.done.forEach((h) => h('pm2.action'));
			const asked = vi.spyOn(realAgent, 'call').mockRejectedValue(new Error('pm2 is silent'));
			const ran = acts();
			await expect(
				persistWrite(row, 'uploads', { db, agent: quiet, action: ran.action })
			).rejects.toThrow('pm2 is silent');
			expect(ran.done).toEqual([]);
			expect(owed()).toEqual([]);
			asked.mockRestore();
		});

		// regression: moved and linked, but not on the list: the next release had no link
		it('has the path on the list before the start, and goes on with a move the panel ended in', async () => {
			const listed = (): string[] => JSON.parse(getApp(row.id, db)!.sharedPaths) as string[];
			const seen: string[][] = [];
			await persistWrite(row, 'uploads', {
				db,
				agent: quiet,
				action: (_r, a) => Promise.resolve(void (a === 'restart' && seen.push(listed()))),
				running: () => Promise.resolve(true)
			});
			expect(seen).toEqual([['uploads']]);
			const away: AgentLike = {
				call: () =>
					Promise.reject(new AgentError('internal', 'connection closed', { unreachable: true }))
			};
			const cut = (_r: AppRow, a: 'stop' | 'restart') =>
				a === 'restart' ? Promise.reject(new Error('gone')) : Promise.resolve();
			const running = () => Promise.resolve(true);
			await expect(
				persistWrite(row, 'data', { db, agent: away, action: cut, running })
			).rejects.toThrow('gone');
			expect(listed()).toEqual(['uploads']);
			const later = acts();
			const next = {
				db,
				agent: quiet,
				action: later.action,
				running: () => Promise.resolve(false)
			};
			expect(await endInterruptedPersists(next)).toEqual([row.id]);
			expect(listed()).toEqual(['uploads', 'data']);
			expect(later.done).toEqual(['stop', 'restart']);
			expect(getSetting('persist_moves', db)).toEqual({});
			// one the server refused is over
			const no: AgentLike = { call: () => Promise.reject(new AgentError('exec_failed', 'mv')) };
			await expect(
				persistWrite(row, 'more', { db, agent: no, action: acts().action, running })
			).rejects.toThrow('mv');
			expect(getSetting('persist_moves', db)).toEqual({});
		});

		it('starts the app at the next panel start when the start after the move did not happen', async () => {
			const cut = (_r: AppRow, a: 'stop' | 'restart') =>
				a === 'restart' ? Promise.reject(new Error('the panel is ending')) : Promise.resolve();
			await expect(
				persistWrite(row, 'uploads', {
					db,
					agent: quiet,
					action: cut,
					running: () => Promise.resolve(true)
				})
			).rejects.toThrow('the panel is ending');
			expect(owed()).toEqual([row.id]);
			const later = acts();
			expect(await endInterruptedPersists({ db, action: later.action })).toEqual([row.id]);
			expect(later.done).toEqual(['restart']);
			expect(owed()).toEqual([]);
			// nothing owed: nothing is started
			expect(await endInterruptedPersists({ db, action: later.action })).toEqual([]);
		});
	});
});
