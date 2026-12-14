// restore <archive> [--verify]: --verify only checks the archive (integrity_check); otherwise stops the panel,
// restores DB + config, starts it again.
import { mkdtempSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const [archive] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const verifyOnly = process.argv.includes('--verify');
if (!archive || !existsSync(archive)) {
	console.error('Kullanım: npm run restore -- <yedek.tar.gz> [--verify]');
	process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), 'atc-restore-'));
try {
	execFileSync('tar', ['-xzf', archive, '-C', work]);
	const dbFile = join(work, 'panel.db');
	const db = new Database(dbFile, { readonly: true });
	const check = db.prepare('PRAGMA integrity_check').pluck().get();
	const tables = db.prepare("select count(*) from sqlite_master where type='table'").pluck().get();
	db.close();
	if (check !== 'ok') throw new Error(`integrity_check: ${check}`);
	console.log(`Arşiv geçerli: ${tables} tablo, integrity_check ok`);
	if (verifyOnly) process.exit(0);
	const panel = readEnv('panel');
	const target = panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
	execFileSync('systemctl', ['stop', 'atc-panel']);
	for (const suffix of ['', '-wal', '-shm']) rmSync(target + suffix, { force: true });
	copyFileSync(dbFile, target);
	execFileSync('chown', ['atc-panel:atc-panel', target]);
	execFileSync('cp', ['-a', join(work, 'etc') + '/.', CONF_DIR]);
	execFileSync('systemctl', ['start', 'atc-panel']);
	console.log('Geri yükleme tamam; panel yeniden başlatıldı.');
} finally {
	rmSync(work, { recursive: true, force: true });
}
