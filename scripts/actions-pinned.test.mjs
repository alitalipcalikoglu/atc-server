// Every GitHub Action a workflow uses is pinned to a full commit SHA, with the version it is as a
// comment: a tag (`@v4`) can be moved to other code by whoever controls the action's repository, and
// the release workflow publishes what every server installs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The `uses:` lines of a workflow text that are not pinned: [line number, text]. */
export function unpinned(text) {
	const out = [];
	text.split('\n').forEach((line, i) => {
		const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
		if (!m) return;
		// a local action or a Docker image digest is pinned by itself
		if (m[1].startsWith('./') || /^docker:\/\/.+@sha256:[0-9a-f]{64}$/.test(m[1])) return;
		const pinned = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(m[1]);
		const tagged = /^\s+#\s*v\d+\.\d+\.\d+\s*$/.test(m[2]);
		if (!pinned || !tagged) out.push([i + 1, line.trim()]);
	});
	return out;
}

test('every action in the workflows is pinned to a commit SHA with its version', () => {
	// the repository's own actions use others as well
	const files = globSync('.github/{workflows/*,actions/*/action}.{yml,yaml}', { cwd: root });
	assert.ok(files.some((f) => f.includes('actions/')) && files.length > 1);
	for (const f of files) {
		const text = readFileSync(join(root, f), 'utf8');
		assert.ok(/uses:/.test(text), `${f} uses no action`);
		assert.deepEqual(unpinned(text), [], `${f} has actions not pinned to a commit SHA`);
	}
});

test('a tag, a branch or a SHA without its version comment is refused', () => {
	const sha = 'a'.repeat(40);
	assert.deepEqual(
		unpinned(
			[
				'      - uses: actions/checkout@v4',
				'      - uses: actions/setup-node@main',
				`      - uses: actions/cache@${sha}`,
				`        uses: actions/upload-artifact@${sha.slice(1)} # v4.6.2`,
				`      - uses: actions/checkout@${sha} # v4.4.0`,
				'      - uses: ./.github/actions/local'
			].join('\n')
		).map(([n]) => n),
		[1, 2, 3, 4]
	);
});
