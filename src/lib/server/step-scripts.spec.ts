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
});
