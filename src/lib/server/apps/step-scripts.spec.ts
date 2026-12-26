import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ops } from '#lib/shared/agent/ops.js';
import { ENV_FILE_SCRIPT } from './env-file.js';
import { MIRROR_LFS_SCRIPT, MIRROR_SCRIPT } from '#lib/server/git/git-access.js';
import { LFS_CHECK, LFS_SCRIPT, MODULES_SCRIPT } from '#lib/server/git/git-fetch.js';
import { PROBE_SCRIPT } from './repo-probe.js';

describe('the scripts the panel runs as steps', () => {
	// regression (1.38.0): the mirror script grew past the agent's 2000 characters for an argument,
	// and every deploy from a Git account was refused before it started; the tests ran with a fake
	// runner that never looked at the agent's limits
	it('are all accepted by the agent', () => {
		const scripts = {
			ENV_FILE_SCRIPT,
			MIRROR_SCRIPT,
			MIRROR_LFS_SCRIPT,
			LFS_CHECK,
			LFS_SCRIPT,
			MODULES_SCRIPT,
			PROBE_SCRIPT
		};
		for (const [name, script] of Object.entries(scripts)) {
			const parsed = ops['job.runSteps'].params.safeParse({
				lockKey: 'x',
				user: 'app-x',
				cwd: '/srv/apps/x',
				steps: [
					{ name: 'fetch', cmd: 'bash', args: ['-c', script, 'fetch', 'o/r', 'main', 'https://h'] }
				]
			});
			expect(parsed.success, name).toBe(true);
		}
	});

	// review item: the mirror kept every version of every file in Git LFS for ever
	it('keeps in the mirror only the Git LFS files of the branch', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lfs-'));
		try {
			const bin = join(dir, 'bin');
			mkdirSync(bin);
			// git as the script sees it: the fetch works, the branch's last commit has one file
			writeFileSync(
				join(bin, 'git'),
				'#!/bin/sh\ncase "$*" in *ls-files*) echo "aaa1 - big.bin";; esac\nexit 0\n'
			);
			chmodSync(join(bin, 'git'), 0o755);
			const objects = join(dir, 'repo.git/lfs/objects/aa/a1');
			mkdirSync(objects, { recursive: true });
			writeFileSync(join(objects, 'aaa1'), 'now');
			mkdirSync(join(dir, 'repo.git/lfs/objects/bb/b2'), { recursive: true });
			writeFileSync(join(dir, 'repo.git/lfs/objects/bb/b2/bbb2'), 'before');
			execFileSync('bash', ['-c', MIRROR_LFS_SCRIPT, 'lfs', 'o/r', 'main', 'https://h'], {
				cwd: dir,
				env: { PATH: `${bin}:/usr/bin:/bin` }
			});
			expect(existsSync(join(objects, 'aaa1'))).toBe(true);
			expect(existsSync(join(dir, 'repo.git/lfs/objects/bb/b2/bbb2'))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	// audit 2026-12-23: every kept release held each file in Git LFS twice, once under .git
	it('leaves no second copy of the Git LFS files in a release', () => {
		const dir = mkdtempSync(join(tmpdir(), 'lfs-'));
		try {
			const bin = join(dir, 'bin');
			mkdirSync(bin);
			const git = (script: string) => {
				writeFileSync(join(bin, 'git'), `#!/bin/sh\n${script}\n`);
				chmodSync(join(bin, 'git'), 0o755);
			};
			const store = join(dir, 'mirror/lfs');
			mkdirSync(join(store, 'objects/aa/a1'), { recursive: true });
			writeFileSync(join(store, 'objects/aa/a1/aaa1'), 'big');
			const release = (name: string) => {
				const at = join(dir, name);
				mkdirSync(join(at, '.git/modules/sub/lfs/objects/cc'), { recursive: true });
				writeFileSync(join(at, '.git/modules/sub/lfs/objects/cc/ccc3'), 'big');
				writeFileSync(join(at, 'app.js'), '');
				return at;
			};
			const run = (at: string) =>
				execFileSync('bash', ['-c', LFS_SCRIPT, 'lfs', at], {
					env: { PATH: `${bin}:/usr/bin:/bin`, ATC_LFS_STORE: store },
					encoding: 'utf8'
				});
			git('exit 0');
			const good = release('good');
			run(good);
			expect(existsSync(join(good, '.git/lfs/objects'))).toBe(false);
			expect(existsSync(join(good, '.git/modules/sub/lfs/objects'))).toBe(false);
			expect(existsSync(join(good, 'app.js'))).toBe(true);
			// the mirror is nobody's to empty from here
			expect(existsSync(join(store, 'objects/aa/a1/aaa1'))).toBe(true);
			// files that could not be written out: what was fetched for them stays
			git('case "$*" in *checkout*) exit 1;; esac\nexit 0');
			const bad = release('bad');
			expect(run(bad)).toContain('they stay as pointers');
			expect(existsSync(join(bad, '.git/lfs/objects/aa/a1/aaa1'))).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
