import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { heavy, inLine, SEARCH_WAIT_MAX } from '../limiter.ts';
import { searchCollector, searchCommand } from './fs-search.ts';
import { execLines } from '../exec.ts';

const root = mkdtempSync(join(tmpdir(), 'search-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A search in its line, as the server runs it. */
const turn = <T>(signal: AbortSignal, work: () => Promise<T>) => inLine('fs.search', work, signal);

/** What the op answers: the walk's records fed to the collector until it has enough. */
const run = (dir: string, pattern: string, limit: number, most = 1000) => {
	const { cmd, args } = searchCommand(dir, pattern);
	const out = execFileSync(cmd, args, { encoding: 'utf8' });
	const found = searchCollector(dir, limit, most);
	for (const record of out.split('\0').slice(0, -1)) if (!found.take(record)) break;
	return found.result();
};

describe('fs.search', () => {
	// review item: a search from / walked /proc and /sys and every match to the end, then the panel
	// asked for each match's type one call at a time
	it('takes the type from the walk, skips module folders and stops after the limit', () => {
		mkdirSync(join(root, 'notes'));
		writeFileSync(join(root, 'notes/note-a.txt'), 'a');
		symlinkSync(join(root, 'notes/note-a.txt'), join(root, 'note-link'));
		mkdirSync(join(root, 'node_modules/note-pkg'), { recursive: true });
		for (let i = 0; i < 30; i++) writeFileSync(join(root, `note-${i}.md`), '');

		expect(run(join(root, 'notes'), '*note*', 5)).toEqual({
			matches: [{ path: join(root, 'notes/note-a.txt'), type: 'file' }],
			truncated: false
		});
		const all = run(root, '*NOTE*', 5);
		expect(all.matches).toHaveLength(5);
		expect(all.truncated).toBe(true);
		expect(all.matches.some((m) => m.path.includes('node_modules'))).toBe(false);
		expect(run(root, '*link*', 5).matches).toEqual([
			{ path: join(root, 'note-link'), type: 'symlink' }
		]);
		expect(run(root, '*notes*', 5).matches).toEqual([{ path: join(root, 'notes'), type: 'dir' }]);
	});

	// regression: a name found nowhere walked the whole disk, however long that took
	it('stops after the entries it may look at and says the results are limited', () => {
		const wide = join(root, 'wide');
		mkdirSync(wide);
		for (let i = 0; i < 50; i++) writeFileSync(join(wide, `file-${i}`), '');
		writeFileSync(join(wide, 'zz-rare'), '');
		expect(run(wide, '*rare*', 5)).toEqual({
			matches: [{ path: join(wide, 'zz-rare'), type: 'file' }],
			truncated: false
		});
		expect(run(wide, '*nowhere*', 5, 20)).toEqual({ matches: [], truncated: true });
	});

	// regression: find's complaints were read as matches, and a walk that could not read a folder
	// looked complete
	it('tells the complaints of the walk apart from its matches', async () => {
		const closed = join(root, 'closed');
		mkdirSync(join(closed, 'inner'), { recursive: true });
		writeFileSync(join(closed, 'inner/secret-note'), '');
		writeFileSync(join(root, 'open-note'), '');
		execFileSync('chmod', ['000', closed]);
		try {
			const { cmd, args } = searchCommand(root, '*note*');
			const records: string[] = [];
			const errors: string[] = [];
			const code = await execLines(cmd, args, {
				timeoutMs: 10_000,
				signal: new AbortController().signal,
				separator: '\0',
				onLine: (r) => void records.push(r),
				onError: (e) => void errors.push(e)
			});
			// root reads every folder: nothing to complain of
			if (process.getuid?.() === 0) return;
			expect(code).not.toBe(0);
			expect(errors.join('\n')).toContain('closed');
			expect(records.some((r) => r.includes('Permission denied'))).toBe(false);
			expect(records.some((r) => r.endsWith('open-note'))).toBe(true);
		} finally {
			execFileSync('chmod', ['755', closed]);
		}
	});

	// regression: the output was split at line breaks, which a file name may hold
	it('reads a name with a line break in it as one match', () => {
		const odd = join(root, 'odd');
		mkdirSync(odd);
		writeFileSync(join(odd, 'two\nlines.txt'), '');
		expect(run(odd, '*lines*', 5).matches).toEqual([
			{ path: join(odd, 'two\nlines.txt'), type: 'file' }
		]);
	});

	// regression: searches waiting for their turn were not bounded, and one given up still waited
	it('lets a few searches wait, refuses more, and drops one given up while it waits', async () => {
		const release: (() => void)[] = [];
		const hold = () => new Promise<void>((done) => release.push(done));
		const free = new AbortController().signal;
		const walking = [turn(free, hold), turn(free, hold)];
		const leaving = new AbortController();
		const given = turn(leaving.signal, () => Promise.resolve('ran'));
		const waiting = Array.from({ length: SEARCH_WAIT_MAX - 1 }, () =>
			turn(free, () => Promise.resolve('ran'))
		);
		await expect(turn(free, () => Promise.resolve('ran'))).rejects.toMatchObject({
			code: 'busy'
		});
		// regression: the waiting ones each held a place of the heavy reads
		expect(heavy.active).toBe(2);
		leaving.abort();
		await expect(given).rejects.toBeInstanceOf(AgentError);
		// its place is free again
		const late = turn(free, () => Promise.resolve('ran'));
		for (const done of release) done();
		await Promise.all(walking);
		expect(await Promise.all([...waiting, late])).toEqual(Array(SEARCH_WAIT_MAX).fill('ran'));
	});
});
