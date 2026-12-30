import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./go-sbom.mjs', import.meta.url));
const run = (input) =>
	JSON.parse(execFileSync(process.execPath, [script, 'atc-caddy', '2.1', 'go1.26.1'], { input }));

// regression: the published list of packages named those of npm alone
test('lists the modules of a Go program and its standard library', () => {
	const bom = run('atc.dev/x\ngithub.com/a/b v1.2.3\n');
	assert.equal(bom.bomFormat, 'CycloneDX');
	assert.deepEqual(
		bom.components.map((c) => c.purl),
		['pkg:golang/stdlib@v1.26.1', 'pkg:golang/github.com/a/b@v1.2.3']
	);
});

test('refuses an empty list', () => {
	assert.throws(() =>
		execFileSync(process.execPath, [script, 'x', '1', 'go1'], { input: '', stdio: 'pipe' })
	);
});
