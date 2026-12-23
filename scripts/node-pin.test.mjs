import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// review (whole-project analysis): Node was checked against a list fetched from where it came from
test('the installer carries the sum of the Node it installs, for both machines', () => {
	const sh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
	const version = /^NODE_VERSION="\$\{ATC_NODE_VERSION:-(v[0-9.]+)\}"/m.exec(sh)?.[1];
	assert.ok(version, 'default Node version');
	for (const arch of ['x64', 'arm64']) {
		const line = new RegExp(
			`node-${version.replaceAll('.', '\\.')}-linux-${arch}\\.tar\\.xz\\) node_sum=([0-9a-f]{64}) ;;`
		);
		assert.match(sh, line, `sum for ${version} ${arch}`);
	}
});

// audit 2026-12-23: Node's archives name an ordinary account (1001) as the owner of every file and
// tar run by root kept it; the second account of a server owned the program the root agent runs
test("Node is unpacked as root's, and what an earlier installation unpacked is given to root", () => {
	const sh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
	const unpack = sh.split('\n').filter((l) => /^\s*tar -xJf /.test(l));
	assert.equal(unpack.length, 1, 'one place unpacks Node');
	assert.match(unpack[0], /--no-same-owner/);
	for (const dir of ['runtime', 'runtimes'])
		assert.match(
			sh,
			new RegExp(`^chown -hR root:root "\\$APP_DIR/${dir}"$`, 'm'),
			`${dir}/ is given to root on every run, outside any condition`
		);
});
