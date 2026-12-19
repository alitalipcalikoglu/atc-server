// A first installation has no /etc/atc-server/panel.env until its setup step writes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const install = readFileSync(
	join(dirname(fileURLToPath(import.meta.url)), '../install.sh'),
	'utf8'
);

// a port read before the setup step ended the first installation (sed found no file; pipefail and
// set -e stopped the script without a word)
test('install.sh reads nothing of panel.env before setup that fails without it', () => {
	const before = install.slice(0, install.indexOf('log "Yapılandırma"'));
	// top-level lines only: those in functions run on an existing installation
	const reads = before.split('\n').filter((l) => /^\S.*panel\.env/.test(l));
	assert.ok(reads.length > 0);
	for (const line of reads) {
		const r = spawnSync('bash', ['-c', `set -euo pipefail\nCONF_DIR=/nonexistent/atc\n${line}`]);
		assert.equal(r.status, 0, `fails without panel.env: ${line}`);
	}
});
