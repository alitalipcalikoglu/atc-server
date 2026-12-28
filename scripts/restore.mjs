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
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import { askPanel, panelAt } from './lib/panel-http.mjs';
import {
	DEFAULT_REPO,
	keyProblemOf,
	localCopies,
	needsConfig,
	newestMigration,
	problemOf,
	pickSnapshot,
	repoSnapshots,
	unpackCopy,
	unpackSnapshot
} from './lib/panel-copies.mjs';
import { askSecret } from './lib/ask.mjs';
import { CliError, parseArgs, underAdminLock } from './lib/cli.mjs';
import { pendingRestore, RestoreFailed, restorePanel, undoRestore } from './lib/restore-core.mjs';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const BACKUP_DIR = process.env.BACKUP_DIR ?? '/var/backups/atc-server';
const USAGE = `Kullanım (root olarak):
  atc restore --list                   bu sunucudaki kopyaları gösterir
  atc restore --latest                 en yeni sağlam kopyayı geri yükler
  atc restore <yedek.tar.gz | kopya.db> [--verify] [--ignore-key]
  atc restore --repo <depo adresi> [--snapshot <kimlik>] [--verify]
  atc restore --undo                   yarım kalan geri yüklemeyi geri alır`;
let args;
try {
	args = parseArgs(process.argv.slice(2), {
		flags: ['--list', '--latest', '--verify', '--undo', '--ignore-key'],
		values: ['--repo', '--snapshot'],
		positionals: 1
	});
	const ways = [
		args.flags.has('--list'),
		args.flags.has('--latest'),
		args.flags.has('--undo'),
		'--repo' in args.values,
		args.rest.length > 0
	].filter(Boolean).length;
	if (ways > 1) throw new CliError('birden çok iş istendi; yalnız birini yazın');
	if ('--snapshot' in args.values && !('--repo' in args.values))
		throw new CliError('--snapshot yalnız --repo ile kullanılır');
	if (args.flags.has('--verify') && (args.flags.has('--list') || args.flags.has('--undo')))
		throw new CliError('--verify bir kopya ile kullanılır');
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(`${e.message}\n\n${USAGE}`);
	process.exit(1);
}
const repo = args.values['--repo'];
const snapshot = args.values['--snapshot'];
const [archive] = args.rest;
const list = args.flags.has('--list');
const latest = args.flags.has('--latest');
const verifyOnly = args.flags.has('--verify');
const undo = args.flags.has('--undo');
// a copy whose secrets no key at hand opens is restored only when this says so
const ignoreKey = args.flags.has('--ignore-key');

// One installation, update or restore at a time (lib/cli.mjs). A check only reads.
if (!verifyOnly && !list) underAdminLock();

const panel = readEnv('panel');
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
				const res = await askPanel(panelAt(panel.PORT ?? 3900), '/api/health', {
					signal: AbortSignal.timeout(3000)
				});
				if (res.ok) return true;
			} catch {
				// starting
			}
			await sleep(1000);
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
if (!repo && !list && !latest && (!archive || !existsSync(archive))) {
	console.error(USAGE);
	process.exit(1);
}
const dataDir = panel.DATA_DIR ?? '/var/lib/atc-server';
// unpacked beside the backups (root only), not in a shared /tmp: the copies hold the secrets
mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o750 });
// What a run that was cut left: the copies taken apart, with the key of the panel and the database
// in them. This run holds the lock (or only reads, and then leaves those of a restore in progress).
if (!verifyOnly && !list)
	for (const f of readdirSync(BACKUP_DIR))
		if (f.startsWith('.restore-')) rmSync(join(BACKUP_DIR, f), { recursive: true, force: true });
const work = mkdtempSync(join(BACKUP_DIR, '.restore-'));
// a closed terminal or Ctrl-C ends the run without `finally`: the folder goes all the same
for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM'])
	process.on(signal, () => {
		rmSync(work, { recursive: true, force: true });
		process.exit(130);
	});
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
		if (problem === null && !ignoreKey) problem = keyProblemOf(Database, dir, CONF_DIR);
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
			const s = pickSnapshot(all, { id: snapshot, host: hostname() });
			if (!s) throw new Error(`${repo}: panel kayıtlarını içeren yedek bulunamadı`);
			dir = fromRepo(repo, s, password);
		} else dir = tryCopy(archive, (d) => unpackCopy(archive, d));
		if (!dir)
			throw new Error(
				'kopya geri yüklenmedi; hiçbir şey değiştirilmedi. (Gizli değerleri açılmayan bir kopyayı yine de geri yüklemek için --ignore-key: kayıtlı parola, belirteç ve anahtarları panelde yeniden girmeniz gerekir.)'
			);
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
