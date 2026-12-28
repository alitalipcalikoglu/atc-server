// Prints the health of an installation; exit 1 when something is wrong. Safe to run as any user.
import { accessSync, constants, existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { APP_DIR, CONF_DIR, readEnv } from './lib/env.mjs';
import { askPanel, panelAt } from './lib/panel-http.mjs';
import { problemOf, unreadableSettingsOf } from './lib/panel-copies.mjs';
import { pendingRestore } from './lib/restore-core.mjs';
import { closedWebPorts } from './lib/reach.mjs';
import { deepProblems, failedUnits, pinnedNode, spaceProblem } from './lib/doctor-checks.mjs';

const panelEnv = readEnv('panel');
const agentEnv = readEnv('agent');
const socket = agentEnv.AGENT_SOCKET ?? panelEnv.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const port = panelEnv.PORT ?? '3900';
let bad = 0;
const ok = (label, good, detail = '') => {
	console.log(`${good ? 'OK  ' : 'HATA'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!good) bad++;
};
/** Worth knowing and no fault of the installation: said, and the exit code stays. */
const notes = [];
const unitActive = (u) => {
	try {
		return execFileSync('systemctl', ['is-active', u], { encoding: 'utf8' }).trim() === 'active';
	} catch {
		return false;
	}
};

// the version the installer of this release pins, not only its major: a release tested with one
// Node and run with another is how a native module stops loading
const installSh = `${APP_DIR}/current/install.sh`;
const pinned = existsSync(installSh) ? pinnedNode(readFileSync(installSh, 'utf8')) : null;
ok(
	'Node sürümü',
	pinned ? process.version === pinned : process.version.startsWith('v26'),
	pinned && process.version !== pinned
		? `${process.version}; kurucunun sürümü ${pinned}`
		: process.version
);
ok(
	`yapılandırma dizini ${CONF_DIR}`,
	existsSync(`${CONF_DIR}/panel.env`) && existsSync(`${CONF_DIR}/agent.env`)
);
ok(
	`uygulama dizini ${APP_DIR}`,
	existsSync(`${APP_DIR}/current/build/index.js`) &&
		existsSync(`${APP_DIR}/current/build-agent/agent.mjs`)
);
// a restore cut short (a crash, a power cut): `atc restore --undo` finishes the way back
const pending = pendingRestore(process.env.BACKUP_DIR ?? '/var/backups/atc-server');
ok(
	'yarım kalan geri yükleme yok',
	pending === null,
	pending ? `${pending.before}: sudo atc restore --undo` : ''
);
// a change of the key cut half way: the panel's next start ends it (scripts/finish-key.mjs)
const keyWaits = existsSync(`${CONF_DIR}/panel.env.new-key`);
ok(
	'yarım kalan anahtar değişikliği yok',
	!keyWaits,
	keyWaits ? 'sudo atc recover new-key ya da sudo systemctl restart atc-panel tamamlar' : ''
);
// a damaged database keeps the panel from starting; only who may read the file is told
const dbFile = panelEnv.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
try {
	accessSync(dbFile, constants.R_OK);
	const Sqlite = createRequire(import.meta.url)('better-sqlite3');
	const problem = problemOf(Sqlite, dbFile);
	ok(
		'panel veritabanı sağlam',
		problem === null,
		problem ? `${problem}: sudo atc restore --latest` : ''
	);
	// a stored setting this release cannot read falls back to its default: named at the panel's start
	const unread = problem === null ? unreadableSettingsOf(Sqlite, dbFile) : [];
	ok(
		'kayıtlı ayarların hepsi okunuyor',
		unread.length === 0,
		unread.length
			? `${unread.join(', ')}: varsayılan kullanılıyor; panelde Ayarlar sayfasından yeniden kaydedin`
			: ''
	);
} catch {
	// not readable for this user
}
// what root runs is root's: Node's archives name another owner and an installation made before 1.62.2
// kept it; the installer and the agent's start put it right
const nodeDirs = [`${APP_DIR}/runtime`, `${APP_DIR}/runtimes`].filter((d) => existsSync(d));
const strangers = spawnSync(
	'find',
	[...nodeDirs, '-xdev', '!', '-user', 'root', '-print', '-quit'],
	{ encoding: 'utf8', timeout: 60_000 }
);
const stranger = (strangers.stdout ?? '').trim();
ok(
	"Node dosyaları root'a ait",
	nodeDirs.length > 0 && strangers.status === 0 && stranger === '',
	stranger ? `${stranger}: "sudo systemctl restart atc-agent" düzeltir` : ''
);
// room for the next update, backup and the database's own writes: by bytes and by file entries
for (const dir of [...new Set(['/', APP_DIR, '/var/lib/atc-server', '/var/backups/atc-server'])]) {
	if (!existsSync(dir)) continue;
	try {
		const problem = spaceProblem(statfsSync(dir));
		ok(`boş yer ${dir}`, problem === null, problem ?? '');
	} catch {
		// not readable for this user
	}
}
// an update whose switch was cut off: the recovery unit puts the earlier release back
const cut = existsSync('/var/lib/atc-server/.update/state');
ok(
	'yarım kalan güncelleme yok',
	!cut,
	cut ? 'sudo systemctl start atc-update-recover.service geri alır' : ''
);
const failed = failedUnits(
	spawnSync(
		'systemctl',
		['list-units', '--failed', '--plain', '--no-legend', 'atc-*', 'pm2-root*'],
		{
			encoding: 'utf8',
			timeout: 30_000
		}
	).stdout ?? ''
);
ok(
	'panelin birimlerinden başarısız olan yok',
	failed.length === 0,
	failed.length ? `${failed.join(', ')}: journalctl -u <birim> ile bakın` : ''
);
ok('caddy.service çalışıyor', unitActive('caddy'));
// only where Docker is installed: a server without containers has none to run
if (spawnSync('systemctl', ['cat', 'docker.service'], { stdio: 'ignore' }).status === 0)
	ok('docker.service çalışıyor', unitActive('docker'));
ok('atc-agent.service çalışıyor', unitActive('atc-agent'));
ok('atc-panel.service çalışıyor', unitActive('atc-panel'));
// the agent starts it only when it starts itself: stopped by hand, a panel that hangs is left so
const watchdog = unitActive('atc-watchdog.timer');
ok(
	'atc-watchdog.timer çalışıyor',
	watchdog,
	watchdog ? '' : 'sudo systemctl enable --now atc-watchdog.timer'
);
// with no app under it pm2 rests: the agent stopped it and starts it with the first app
const pm2Rests = existsSync(`${APP_DIR}/pm2-idle`);
ok(
	pm2Rests ? 'pm2-root.service dinleniyor (uygulama yok)' : 'pm2-root.service çalışıyor',
	pm2Rests || unitActive('pm2-root')
);
// written by the unit; without that directory the daemon cannot start any app
const pm2Record = `${APP_DIR}/pm2-release`;
const pm2Release = existsSync(pm2Record) ? readFileSync(pm2Record, 'utf8').trim() : '';
if (!pm2Rests)
	ok('pm2 sürümü diskte', pm2Release !== '' && existsSync(pm2Release), pm2Release || 'bilinmiyor');
ok(`ajan soketi ${socket}`, existsSync(socket) && statSync(socket).isSocket());
try {
	// deep: the agent of the same version answers and carries out an operation, Caddy runs
	const res = await askPanel(panelAt(port), '/api/health?deep=1', {
		signal: AbortSignal.timeout(15_000)
	});
	const body = res.json();
	const problems = deepProblems(body);
	ok(
		`panel sağlığı :${port}`,
		res.ok && body.ok === true && problems.length === 0,
		problems.length ? problems.join(', ') : JSON.stringify(body)
	);
} catch (e) {
	ok(`panel sağlığı :${port}`, false, e.message);
}
// the agent asks this machine everything the panel will ask; only root may
if (process.getuid?.() === 0) {
	const check = spawnSync(
		process.execPath,
		[`${APP_DIR}/current/build-agent/agent.mjs`, '--check-os'],
		{ encoding: 'utf8', timeout: 120_000 }
	);
	process.stdout.write(check.stdout ?? '');
	if (check.status !== 0) bad++;
}
// ufw answers root only; a server without it has another firewall or none
if (process.getuid?.() === 0) {
	const ufw = spawnSync('ufw', ['status', 'verbose'], {
		encoding: 'utf8',
		timeout: 30_000,
		env: { ...process.env, LC_ALL: 'C' }
	});
	const closed = ufw.status === 0 ? closedWebPorts(ufw.stdout) : [];
	if (closed === null)
		notes.push(
			'güvenlik duvarı kapalı: uygulamaların kendi portları da dışarıdan açılır; sitenin parolası, IP listesi ve saldırı koruması orada geçmez. Panelde Güvenlik › Güvenlik duvarı sekmesinden açın'
		);
	else if (closed.length > 0)
		notes.push(
			`güvenlik duvarında ${closed.join(' ve ')} kapalı: panel ve siteler dışarıdan açılmaz. Açmak için: sudo ufw allow 80,443/tcp`
		);
}
for (const note of notes) console.log(`UYARI ${note}`);
process.exit(bad ? 1 : 0);
