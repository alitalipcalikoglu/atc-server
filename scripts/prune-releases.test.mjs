// install/prune-releases.sh against a release directory in a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../install/prune-releases.sh');

// failed installs piled up newer releases and the pruning, run before the health check, deleted
// the release to switch back to: the installer then had no way back
test('keeps the newest, the one in use, the named ones and the pm2 one', () => {
	const app = mkdtempSync(join(tmpdir(), 'atc-prune-'));
	try {
		const names = ['1.0.0', '1.1.0', '1.2.0', '9.0.0-a', '9.0.0-b', '9.0.0-c', '9.0.0-d'];
		names.forEach((n, i) => {
			const dir = join(app, 'releases', n);
			mkdirSync(dir, { recursive: true });
			const t = new Date(2026, 0, 1 + i);
			utimesSync(dir, t, t);
		});
		symlinkSync(join(app, 'releases', '9.0.0-d'), join(app, 'current'));
		writeFileSync(join(app, 'pm2-release'), join(app, 'releases', '1.0.0'));
		execFileSync('bash', [script, app, '3', join(app, 'releases', '1.2.0')]);
		assert.deepEqual(readdirSync(join(app, 'releases')).sort(), [
			'1.0.0',
			'1.2.0',
			'9.0.0-b',
			'9.0.0-c',
			'9.0.0-d'
		]);
		// the old two-argument call still works
		execFileSync('bash', [script, app, '2']);
		assert.deepEqual(readdirSync(join(app, 'releases')).sort(), ['1.0.0', '9.0.0-c', '9.0.0-d']);
	} finally {
		rmSync(app, { recursive: true, force: true });
	}
});
