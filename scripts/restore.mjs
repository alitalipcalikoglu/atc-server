// restore <archive.tar.gz | copy.db> | --list | --latest | --repo <address> [--snapshot <id>] | --undo
//   <archive>  stops the panel, restores the database and /etc/atc-server (a .db copy: the database
//              alone), starts it again; any failure puts the previous state back
//              (scripts/lib/restore-core.mjs)
//   --list     the copies this server has, and whether each one is whole
//   --latest   the newest whole copy: the way back when panel.db is damaged and the panel is down
//   --repo     a snapshot of any backup repository (restic address; the password is asked for, or
//              read from RESTIC_PASSWORD; keys for S3 and the like come from the environment)
//   --verify   only checks the copy (integrity_check), changes nothing
//   --undo     finishes the way back from a restore that did not end (a crash, a power cut)
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import {
	DEFAULT_REPO,
	localCopies,
	needsConfig,
	newestMigration,
	problemOf,
	repoSnapshots,
	unpackCopy,
	unpackSnapshot
} from './lib/panel-copies.mjs';
import { askSecret } from './lib/ask.mjs';
import { pendingRestore, RestoreFailed, restorePanel, undoRestore } from './lib/restore-core.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const BACKUP_DIR = process.env.BACKUP_DIR ?? '/var/backups/atc-server';
const args = process.argv.slice(2);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const repo = valueOf('--repo');
const snapshot = valueOf('--snapshot');
const [archive] = args.filter((a) => !a.startsWith('--') && a !== repo && a !== snapshot);
const list = args.includes('--list');
const latest = args.includes('--latest');
const verifyOnly = args.includes('--verify');
const undo = args.includes('--undo');

// One installation, update or restore at a time (install.sh and install/update.sh take the same
// lock): this one runs again under `flock`, which holds it until it ends. A check only reads.
const ADMIN_LOCK = '/run/lock/atc-server-admin.lock';
const BUSY = 75;
if (!verifyOnly && !list && process.env.ATC_ADMIN_LOCK_HELD !== '1') {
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
	note: (line) => console.log(line),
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
const USAGE = `Kullanım (root olarak):
  npm run restore -- --list                   bu sunucudaki kopyaları gösterir
  npm run restore -- --latest                 en yeni sağlam kopyayı geri yükler
  npm run restore -- <yedek.tar.gz | kopya.db> [--verify]
  npm run restore -- --repo <depo adresi> [--snapshot <kimlik>] [--verify]
  npm run restore -- --undo                   yarım kalan geri yüklemeyi geri alır`;
if (args.includes('--repo') ? !repo : !list && !latest && (!archive || !existsSync(archive))) {
	console.error(USAGE);
	process.exit(1);
}
const dataDir = panel.DATA_DIR ?? '/var/lib/atc-server';
// unpacked beside the backups (root only), not in a shared /tmp: the copies hold the secrets
mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o750 });
const work = mkdtempSync(join(BACKUP_DIR, '.restore-'));
let step = 0;
// what this release can read: a copy of a newer schema is passed over like a damaged one
const newest = newestMigration(join(import.meta.dirname, '..'));
/** Takes a copy apart and checks it; null when it is not whole. */
function tryCopy(label, unpack) {
	const dir = join(work, String(step++));
	mkdirSync(dir, { mode: 0o700 });
	let problem;
	try {
		unpack(dir);
		problem = problemOf(Database, join(dir, 'panel.db'), newest);
	} catch (e) {
		problem = e instanceof Error ? e.message : String(e);
	}
	console.log(
		`${problem === null ? 'sağlam ' : 'bozuk  '} ${label}${problem ? `  (${problem})` : ''}`
	);
	if (problem === null) return dir;
	rmSync(dir, { recursive: true, force: true });
	return null;
}
const when = (iso) => new Date(iso).toLocaleString('tr-TR');
const fromLocal = (c) => tryCopy(`${when(c.at)}  ${c.path}`, (dir) => unpackCopy(c.path, dir));
const fromRepo = (address, s, password) =>
	tryCopy(`${when(s.at)}  ${address} · ${s.id} (${s.host})`, (dir) =>
		unpackSnapshot(address, s.id, dir, { dataDir, confDir: CONF_DIR, password })
	);
/** The panel's own repository has no password; null when there is none to read. */
function ownSnapshots() {
	if (!existsSync(join(DEFAULT_REPO, 'config'))) return [];
	try {
		return repoSnapshots(DEFAULT_REPO);
	} catch (e) {
		console.error(`${DEFAULT_REPO} okunamadı: ${e.message}`);
		return [];
	}
}
/** Every copy on this server, newest first: files and snapshots together. */
const everyCopy = () =>
	[
		...localCopies({ backupDir: BACKUP_DIR, dataDir }).map((c) => ({
			at: c.at,
			open: () => fromLocal(c)
		})),
		...ownSnapshots().map((s) => ({ at: s.at, open: () => fromRepo(DEFAULT_REPO, s, '') }))
	].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
const LISTED = 10;

let code = 0;
try {
	let dir = null;
	if (list) {
		const copies = everyCopy();
		if (copies.length === 0) console.log('Bu sunucuda panel veritabanının kopyası yok.');
		for (const c of copies.slice(0, LISTED)) {
			const d = c.open();
			if (d) rmSync(d, { recursive: true, force: true });
		}
	} else {
		if (latest) {
			for (const c of everyCopy()) if ((dir = c.open())) break;
			if (!dir) throw new Error('bu sunucuda sağlam bir kopya bulunamadı; başka depo için --repo');
		} else if (repo) {
			const password =
				process.env.RESTIC_PASSWORD ??
				(repo === DEFAULT_REPO ? '' : (await askSecret('Depo parolası: '))[0]);
			const all = repoSnapshots(repo, password);
			const s = snapshot ? all.find((x) => x.id === snapshot.slice(0, 8)) : all[0];
			if (!s) throw new Error(`${repo}: panel kayıtlarını içeren yedek bulunamadı`);
			dir = fromRepo(repo, s, password);
		} else dir = tryCopy(archive, (d) => unpackCopy(archive, d));
		if (!dir) throw new Error('kopya sağlam değil; hiçbir şey değiştirilmedi');
		// an archive that was named is restored whole, as ever
		if ((latest || repo) && !needsConfig(dir, CONF_DIR))
			rmSync(join(dir, 'etc'), { recursive: true, force: true });
		if (!verifyOnly) {
			const { before } = await restorePanel(dir, deps);
			console.log(`Geri yükleme tamam; panel yeniden başlatıldı. Önceki hâl: ${before}`);
		}
	}
} catch (e) {
	console.error(`Geri yükleme başarısız: ${e instanceof Error ? e.message : String(e)}`);
	code = e instanceof RestoreFailed && !e.undone ? 2 : 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
process.exit(code);
