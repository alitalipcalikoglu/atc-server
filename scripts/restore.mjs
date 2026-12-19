// restore <archive> [--verify] | --undo
//   --verify  only checks the archive (integrity_check)
//   <archive> stops the panel, restores the database and /etc/atc-server, starts it again; any
//             failure puts the previous state back (scripts/lib/restore-core.mjs)
//   --undo    finishes the way back from a restore that did not end (a crash, a power cut)
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import { pendingRestore, RestoreFailed, restorePanel, undoRestore } from './lib/restore-core.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const BACKUP_DIR = process.env.BACKUP_DIR ?? '/var/backups/atc-server';
const args = process.argv.slice(2);
const [archive] = args.filter((a) => !a.startsWith('--'));
const verifyOnly = args.includes('--verify');
const undo = args.includes('--undo');

// One installation, update or restore at a time (install.sh and install/update.sh take the same
// lock): this one runs again under `flock`, which holds it until it ends. A check only reads.
const ADMIN_LOCK = '/run/lock/atc-server-admin.lock';
const BUSY = 75;
if (!verifyOnly && process.env.ATC_ADMIN_LOCK_HELD !== '1') {
	const r = spawnSync(
		'flock',
		['-n', '-E', String(BUSY), ADMIN_LOCK, process.execPath, ...process.argv.slice(1)],
		{ stdio: 'inherit', env: { ...process.env, ATC_ADMIN_LOCK_HELD: '1' } }
	);
	if (r.status === BUSY)
		console.error(
			'Başka bir kurulum, güncelleme ya da geri yükleme sürüyor; bitince yeniden deneyin.'
		);
	process.exit(r.status ?? 1);
}

const panel = readEnv('panel');
const base = `http://127.0.0.1:${panel.PORT ?? '3900'}`;
const deps = {
	db: panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db',
	confDir: CONF_DIR,
	backupDir: BACKUP_DIR,
	Database,
	stop: () => execFileSync('systemctl', ['stop', 'atc-panel']),
	start: () => execFileSync('systemctl', ['start', 'atc-panel']),
	owner: (file) => execFileSync('chown', ['atc-panel:atc-panel', file]),
	async healthy() {
		for (let i = 0; i < 90; i++) {
			try {
				const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
				if (res.ok) return true;
			} catch {
				// starting
			}
			await new Promise((r) => setTimeout(r, 1000));
		}
		return false;
	}
};

if (undo) {
	const pending = pendingRestore(BACKUP_DIR);
	if (!pending) {
		console.log('Yarım kalmış geri yükleme yok.');
		process.exit(0);
	}
	const ok = await undoRestore(deps);
	console.log(
		ok
			? `Geri yüklemeden önceki hâle dönüldü (${pending.before}); panel çalışıyor.`
			: `Geri yüklemeden önceki hâl yerine kondu (${pending.before}) ama panel sağlıklı açılmadı: journalctl -u atc-panel`
	);
	process.exit(ok ? 0 : 1);
}
if (!archive || !existsSync(archive)) {
	console.error('Kullanım: npm run restore -- <yedek.tar.gz> [--verify] | --undo');
	process.exit(1);
}
// unpacked beside the backups (root only), not in a shared /tmp: the archive holds the secrets
mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o750 });
const work = mkdtempSync(join(BACKUP_DIR, '.restore-'));
let code = 0;
try {
	execFileSync('tar', ['-xzf', archive, '-C', work]);
	const dbFile = join(work, 'panel.db');
	if (!existsSync(dbFile) || !existsSync(join(work, 'etc')))
		throw new Error('arşivde panel.db ya da etc/ yok');
	const db = new Database(dbFile, { readonly: true });
	const check = db.prepare('PRAGMA integrity_check').pluck().get();
	const tables = db.prepare("select count(*) from sqlite_master where type='table'").pluck().get();
	db.close();
	if (check !== 'ok') throw new Error(`integrity_check: ${check}`);
	console.log(`Arşiv geçerli: ${tables} tablo, integrity_check ok`);
	if (!verifyOnly) {
		const { before } = await restorePanel(work, deps);
		console.log(`Geri yükleme tamam; panel yeniden başlatıldı. Önceki hâl: ${before}`);
	}
} catch (e) {
	if (!(e instanceof RestoreFailed)) throw e;
	console.error(`Geri yükleme başarısız: ${e.message}`);
	code = 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
process.exit(code);
