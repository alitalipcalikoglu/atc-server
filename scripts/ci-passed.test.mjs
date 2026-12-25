// The release workflow signs a tag only when the CI run of its commit passed: scripts/ci-passed.sh
// against a stand-in for `gh` that reports a given run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// review 2026-12-25: 1.62.29 was signed with two failed tests in WebKit, the engine of the iPhone
test('a release waits for the WebKit run as well, which every push to main starts', () => {
	const root = join(dirname(script), '..');
	const read = (f) => readFileSync(join(root, f), 'utf8');
	assert.match(
		read('.github/workflows/release.yml'),
		/ci-passed\.sh "\$GITHUB_SHA" 60 webkit\.yml/
	);
	// a list of paths left the commit of a release without a run, and the release waited for it
	const push = /^on:\n +push:\n([^]*?)\n +schedule:/m.exec(read('.github/workflows/webkit.yml'));
	assert.equal(push?.[1].trim(), 'branches: [main]');
	assert.match(read('scripts/ci-passed.sh'), /--workflow "\$workflow"/);
	const local = read('scripts/release.sh');
	assert.ok(
		local.indexOf('webkit.yml') > 0 && local.indexOf('webkit.yml') < local.indexOf('git tag -a')
	);
});

// review 2026-12-25: the real tests on arm64 could fail and the notes still said that all passed
test('the notes of a release name each of its long tests', () => {
	const root = join(dirname(script), '..');
	const flow = readFileSync(join(root, '.github/workflows/os-matrix.yml'), 'utf8');
	assert.match(flow, /needs: \[system, memory, real\]/);
	const dir = mkdtempSync(join(tmpdir(), 'atc-long-'));
	try {
		writeFileSync(
			join(dir, 'gh'),
			`#!/bin/sh\n[ "$2" = view ] && printf 'text\\nUzun testler: old\\n'\nexit 0\n`
		);
		chmodSync(join(dir, 'gh'), 0o755);
		const r = spawnSync(
			'bash',
			[join(root, 'scripts/long-tests-outcome.sh'), 'v1', 'success', 'success', 'failure', 'URL'],
			{
				env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir },
				encoding: 'utf8'
			}
		);
		assert.equal(r.status, 0, r.stderr);
		const notes = readFileSync(join(dir, 'notes.md'), 'utf8');
		assert.match(notes, /^text\nUzun testler: .*yük geçti, arm64 .* \*\*başarısız\*\*/);
		assert.doesNotMatch(notes, /old/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
