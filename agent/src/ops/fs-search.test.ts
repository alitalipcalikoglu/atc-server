import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SEARCH_SCRIPT, searchMatches } from './fs.ts';

const root = mkdtempSync(join(tmpdir(), 'search-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (dir: string, pattern: string, lines: number) =>
	execFileSync('sh', ['-c', SEARCH_SCRIPT, 'search', dir, pattern, String(lines)], {
		encoding: 'utf8'
	});

describe('fs.search', () => {
	// review item: a search from / walked /proc and /sys and every match to the end, then the panel
	// asked for each match's type one call at a time
	it('takes the type from the walk, skips module folders and stops after the limit', () => {
		mkdirSync(join(root, 'notes'));
		writeFileSync(join(root, 'notes/note-a.txt'), 'a');
		symlinkSync(join(root, 'notes/note-a.txt'), join(root, 'note-link'));
		mkdirSync(join(root, 'node_modules/note-pkg'), { recursive: true });
		for (let i = 0; i < 30; i++) writeFileSync(join(root, `note-${i}.md`), '');

		const some = searchMatches(run(join(root, 'notes'), '*note*', 7), join(root, 'notes'), 5);
		expect(some).toEqual({
			matches: [{ path: join(root, 'notes/note-a.txt'), type: 'file' }],
			truncated: false
		});
		const all = searchMatches(run(root, '*NOTE*', 7), root, 5);
		expect(all.matches).toHaveLength(5);
		expect(all.truncated).toBe(true);
		expect(all.matches.some((m) => m.path.includes('node_modules'))).toBe(false);
		const link = searchMatches(run(root, '*link*', 7), root, 5);
		expect(link.matches).toEqual([{ path: join(root, 'note-link'), type: 'symlink' }]);
		const dir = searchMatches(run(root, '*notes*', 7), root, 5);
		expect(dir.matches).toEqual([{ path: join(root, 'notes'), type: 'dir' }]);
	});
});
