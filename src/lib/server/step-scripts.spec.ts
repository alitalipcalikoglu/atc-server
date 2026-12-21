import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ops } from '#lib/shared/agent/ops.js';
import { ENV_FILE_SCRIPT } from './env-file.js';
import { MIRROR_LFS_SCRIPT, MIRROR_SCRIPT } from './git-access.js';
import { LFS_CHECK, LFS_SCRIPT, MODULES_SCRIPT } from './git-fetch.js';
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
});
