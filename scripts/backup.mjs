// Consistent SQLite copy (VACUUM INTO) + config files → /var/backups/atc-server/atc-<ts>.tar.gz. Keeps the last 14.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const panel = readEnv('panel');
const db = panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
const outDir = process.env.BACKUP_DIR ?? '/var/backups/atc-server';
const keep = Number(process.env.BACKUP_KEEP ?? 14);

mkdirSync(outDir, { recursive: true, mode: 0o750 });
const work = mkdtempSync(join(tmpdir(), 'atc-backup-'));
try {
	const src = new Database(db, { readonly: true });
	src.exec(`VACUUM INTO '${join(work, 'panel.db').replace(/'/g, "''")}'`);
	src.close();
	execFileSync('cp', ['-a', CONF_DIR, join(work, 'etc')]);
	const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
	const out = join(outDir, `atc-${ts}.tar.gz`);
	execFileSync('tar', ['-czf', out, '-C', work, 'panel.db', 'etc']);
	execFileSync('chmod', ['0600', out]);
	console.log(`Yedek alındı: ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
	const old = readdirSync(outDir)
		.filter((f) => /^atc-\d+T\d+\.tar\.gz$/.test(f))
		.sort()
		.reverse()
		.slice(keep);
	for (const f of old) unlinkSync(join(outDir, f));
	if (old.length) console.log(`Eski yedek silindi: ${old.length}`);
} finally {
	rmSync(work, { recursive: true, force: true });
}
