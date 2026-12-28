// COMMIT_SCRIPT with the real git: the release folder holds that commit, whatever came after it.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMMIT_SCRIPT } from './deploy-steps.js';

let base = '';
let old = '';
const git = (...args: string[]) =>
	execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], {
		cwd: join(base, 'repo'),
		encoding: 'utf8'
	}).trim();
const run = (commit: string, to: string, from = join(base, 'repo')) =>
	execFileSync('bash', ['-c', COMMIT_SCRIPT, 'inspect', from, commit, join(base, to)], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe']
	}).trim();
const commit = (text: string): string => {
	writeFileSync(join(base, 'repo/file'), text);
	git('add', '.');
	git('commit', '-qm', text);
	return git('rev-parse', 'HEAD');
};

describe('one commit of a repository', () => {
	beforeAll(() => {
		base = mkdtempSync(join(tmpdir(), 'atc-commit-'));
		execFileSync('git', ['init', '-q', join(base, 'repo')]);
		old = commit('old');
		commit('new');
	});
	afterAll(() => rmSync(base, { recursive: true, force: true }));

	it('is what the folder holds, by its number', () => {
		expect(run(old, 'a')).toBe('');
		expect(readFileSync(join(base, 'a/file'), 'utf8')).toBe('old');
		expect(
			execFileSync('git', ['-C', join(base, 'a'), 'rev-parse', 'HEAD'])
				.toString()
				.trim()
		).toBe(old);
	});
	it('is said to be gone when the repository does not have it', () => {
		expect(run('c0ffee'.padEnd(40, '0'), 'b')).toBe('gone');
	});
	it('is an error when the repository cannot be reached', () => {
		expect(() => run(old, 'c', join(base, 'nowhere'))).toThrow();
	});
});
