// What a release is published with, and how the check of an update installs the one before.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// the first installation (curl … | bash) could not be checked: install.sh is published with every
// release, with its SHA-256
test('the release publishes install.sh with its checksum', () => {
	const wf = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
	assert.match(wf, /git show HEAD:install\.sh > dist\/install\.sh/);
	assert.match(wf, /sha256sum install\.sh > install\.sh\.sha256sum/);
	// regression: panels up to 1.31.0 take the first ".sha256" asset for the archive's checksum, so
	// the archive's must stay the only one
	for (const f of ['.github/workflows/release.yml', 'scripts/release.sh'])
		assert.doesNotMatch(readFileSync(join(root, f), 'utf8'), /> "?install\.sh\.sha256"?(?!sum)/);
	// everything in dist/ is uploaded
	assert.match(wf, /gh release (create|upload) "\$GITHUB_REF_NAME" dist\/\*/);
	const local = readFileSync(join(root, 'scripts/release.sh'), 'utf8');
	assert.match(local, /git show HEAD:install\.sh > dist\/install\.sh/);
	assert.match(local, /sha256sum install\.sh > install\.sh\.sha256sum/);
	assert.match(local, /\^install\.sh\.sha256sum\$/);
});

test('the release workflow never replaces the files of a published release', () => {
	const flow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
	assert.doesNotMatch(flow, /--clobber/);
	assert.doesNotMatch(flow, /gh release upload/);
});

// regression: this commit's install.sh may ask of the last release what that one does not have
test('the upgrade check installs the last release with the install.sh of that release', () => {
	const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
	assert.match(ci, /git show "\$tag:install\.sh" > "\$RUNNER_TEMP\/install-previous\.sh"/);
	assert.match(ci, /sudo bash "\$RUNNER_TEMP\/install-previous\.sh" --release "\$tag"/);
	assert.doesNotMatch(ci, /sudo \.\/install\.sh --release/);
});

// the owner's decision of 2026-12-29: a release is checked by its checksum and its number
test('a release has no signature, and its job needs no secret', () => {
	const flow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
	assert.doesNotMatch(flow, /secrets\.|environment:|ssh-keygen/);
	for (const f of ['install.sh', 'install/update.sh'])
		assert.match(readFileSync(join(root, f), 'utf8'), /sha256sum -c --quiet \|\| /);
});
