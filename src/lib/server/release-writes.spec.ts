import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupWrites, writesFindArgs } from './release-writes.js';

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
