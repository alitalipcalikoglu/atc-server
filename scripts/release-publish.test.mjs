// What a release is published with, and how the check of an update installs the one before.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// what a server does not build itself is built by the very steps it would build it with
test('the archive for a processor is built as install.sh builds, and taken only where it fits', () => {
	const install = readFileSync(join(root, 'install.sh'), 'utf8');
	const script = readFileSync(join(root, 'scripts/prebuilt.sh'), 'utf8');
	const steps = /^steps='(.*)'$/m.exec(script)[1];
	assert.ok(install.includes(`'${steps}'`));
	const pinned = /ATC_NODE_VERSION:-v([\d.]+)\}/.exec(install)[1];
	const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
	assert.ok(ci.includes(`node-version: ${pinned} # the one of install.sh`));

	const picks = /ATC_BUILD="\$\{ATC_BUILD:-\}" node -e '([^']*)'/.exec(install)[1];
	const pick = (names, env = {}) => {
		const assets = names.map((name) => ({ name, url: `api/${name}`, browser_download_url: name }));
		const r = spawnSync(process.execPath, ['-e', picks], {
			input: JSON.stringify({ tag_name: 'v2.0.0', assets }),
			encoding: 'utf8',
			env: { ATC_ARCH: 'arm64', ATC_BUILD: '', ATC_WITH_TOKEN: '', ...env }
		});
		return r.status === 0 ? r.stdout.split('\n') : r.status;
	};
	const source = [
		'atc-server-2.0.0.tar.gz',
		'atc-server-2.0.0.tar.gz.sha256',
		'install.sh.sha256sum'
	];
	const built = 'atc-server-2.0.0-linux-arm64.tgz';
	const all = [built, `${built}.sha256sum`, ...source];
	assert.deepEqual(pick(all), [built, `${built}.sha256sum`, 'v2.0.0']);
	assert.deepEqual(pick(all, { ATC_WITH_TOKEN: '1' })[0], `api/${built}`);
	// another processor, no checksum, asked to build, a release of before
	const plain = [source[0], source[1], 'v2.0.0'];
	assert.deepEqual(pick(all, { ATC_ARCH: 'x64' }), plain);
	assert.deepEqual(pick([built, ...source]), plain);
	assert.deepEqual(pick(all, { ATC_BUILD: '1' }), plain);
	assert.deepEqual(pick(source), plain);
	assert.equal(pick(['install.sh']), 2);
});

test('install.sh takes a build only when it was made for this Node and processor and runs here', () => {
	const install = readFileSync(join(root, 'install.sh'), 'utf8');
	const start = install.indexOf('came_built() {');
	const fn = install.slice(start, install.indexOf('\n}\n', start) + 3);
	const dir = mkdtempSync(join(tmpdir(), 'atc-prebuilt-'));
	const put = (path, text) => {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	};
	const taken = (env = {}) =>
		spawnSync(
			'bash',
			[
				'-c',
				`set -euo pipefail; version=2.0.0 NODE_VERSION=v26.1.0 NODE_ARCH=x64\n${fn}came_built "$1"`,
				'x',
				dir
			],
			{ env: { PATH: `${dirname(process.execPath)}:${process.env.PATH}`, ...env } }
		).status === 0;
	try {
		for (const f of ['build/handler.js', 'build-agent/agent.mjs']) put(f, '');
		for (const f of ['argon2', 'node-pty']) put(`node_modules/${f}/index.js`, '');
		assert.equal(taken(), false);
		put('.prebuilt', '2.0.0 v26.1.0 x64\n');
		assert.equal(taken(), true);
		assert.equal(taken({ ATC_BUILD: '1' }), false);
		put('.prebuilt', '2.0.0 v26.2.0 x64\n');
		assert.equal(taken(), false);
		put('.prebuilt', '2.0.0 v26.1.0 x64\n');
		// made with a newer C library than the one here
		put('node_modules/node-pty/index.js', 'throw new Error("GLIBC_2.99 not found")');
		assert.equal(taken(), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
