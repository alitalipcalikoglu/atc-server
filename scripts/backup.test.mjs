// `npm run backup` on a throwaway configuration folder: the files every backup leaves out stay out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const root = join(import.meta.dirname, '..');

// review: `npm run backup` archived /etc/atc-server whole, registry logins in the clear included
test('npm run backup leaves the registry logins out of the archive', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-backup-test-'));
	try {
		const conf = join(dir, 'conf');
		const out = join(dir, 'out');
		mkdirSync(join(conf, 'docker'), { recursive: true });
		const db = new Database(join(dir, 'panel.db'));
		db.exec('CREATE TABLE t (x)');
		db.close();
		writeFileSync(join(conf, 'panel.env'), `DATABASE_URL=${join(dir, 'panel.db')}\n`);
		writeFileSync(join(conf, 'registry-accounts.json'), '{"secret":"pw"}');
		writeFileSync(join(conf, 'docker/config.json'), '{"auths":{}}');
		execFileSync(process.execPath, [join(root, 'scripts/backup.mjs')], {
			env: { ...process.env, ATC_CONF_DIR: conf, BACKUP_DIR: out },
			stdio: 'pipe'
		});
		const [archive] = readdirSync(out);
		const listed = execFileSync('tar', ['-tzf', join(out, archive)], { encoding: 'utf8' })
			.split('\n')
			.filter(Boolean);
		assert.ok(listed.includes('panel.db'));
		assert.ok(listed.includes('etc/panel.env'));
		assert.ok(!listed.some((f) => f.includes('registry-accounts') || f.startsWith('etc/docker')));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
