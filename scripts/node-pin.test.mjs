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
