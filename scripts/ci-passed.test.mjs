// The release workflow signs a tag only when the CI run of its commit passed: scripts/ci-passed.sh
// against a stand-in for `gh` that reports a given run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'ci-passed.sh');

/** Runs the script with `gh run list` answering `run` ("status conclusion id", or nothing). */
function passes(run, minutes = '0') {
	const dir = mkdtempSync(join(tmpdir(), 'atc-ci-'));
	try {
		writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' '${run}'\n`);
		chmodSync(join(dir, 'gh'), 0o755);
		const r = spawnSync('bash', [script, 'abc123', minutes], {
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'x/y' },
			encoding: 'utf8'
		});
		return r.status === 0;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// a tag on a commit whose tests failed was signed and published all the same
test('signs only a commit whose CI run passed', () => {
	assert.equal(passes('completed success 7'), true);
	assert.equal(passes('completed failure 7'), false);
	assert.equal(passes('completed cancelled 7'), false);
	// still running past the wait, or never run
	assert.equal(passes('in_progress  7'), false);
	assert.equal(passes(''), false);
});
