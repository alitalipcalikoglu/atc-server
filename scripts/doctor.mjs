// Prints the health of an installation; exit 1 when something is wrong. Safe to run as any user.
import { accessSync, constants, existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { APP_DIR, CONF_DIR, readEnv } from './lib/env.mjs';
import { askPanel, panelAt } from './lib/panel-http.mjs';
import { problemOf, unreadableSettingsOf } from './lib/panel-copies.mjs';
import { pendingRestore } from './lib/restore-core.mjs';
import { closedWebPorts } from './lib/reach.mjs';
import {
	deepProblems,
	failedUnits,
	pinnedNode,
	spaceProblem,
	watchdogLooked
} from './lib/doctor-checks.mjs';
import { language, say } from './lib/lang.mjs';

const panelEnv = readEnv('panel');
const agentEnv = readEnv('agent');
const socket = agentEnv.AGENT_SOCKET ?? panelEnv.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const port = panelEnv.PORT ?? '3900';
let bad = 0;
const ok = (label, good, detail = '') => {
	console.log(`${good ? 'OK  ' : say('HATA', 'FAIL')} ${label}${detail ? `  (${detail})` : ''}`);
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
	say('Node sürümü', 'Node version'),
	pinned ? process.version === pinned : process.version.startsWith('v26'),
	pinned && process.version !== pinned
		? say(
				`${process.version}; kurucunun sürümü ${pinned}`,
				`${process.version}; the installer brings ${pinned}`
			)
		: process.version
);
ok(
	say(`yapılandırma dizini ${CONF_DIR}`, `configuration folder ${CONF_DIR}`),
	existsSync(`${CONF_DIR}/panel.env`) && existsSync(`${CONF_DIR}/agent.env`)
);
ok(
	say(`uygulama dizini ${APP_DIR}`, `application folder ${APP_DIR}`),
	existsSync(`${APP_DIR}/current/build/index.js`) &&
		existsSync(`${APP_DIR}/current/build-agent/agent.mjs`)
);
// a restore cut short (a crash, a power cut): `atc restore --undo` finishes the way back
const pending = pendingRestore(process.env.BACKUP_DIR ?? '/var/backups/atc-server');
ok(
	say('yarım kalan geri yükleme yok', 'no unfinished restore'),
	pending === null,
	pending ? `${pending.before}: sudo atc restore --undo` : ''
);
// a change of the key cut half way: the panel's next start ends it (scripts/finish-key.mjs)
const keyWaits = existsSync(`${CONF_DIR}/panel.env.new-key`);
ok(
	say('yarım kalan anahtar değişikliği yok', 'no unfinished change of the key'),
	!keyWaits,
	keyWaits
		? say(
				'sudo atc recover new-key ya da sudo systemctl restart atc-panel tamamlar',
				'sudo atc recover new-key or sudo systemctl restart atc-panel finishes it'
			)
		: ''
);
// a damaged database keeps the panel from starting; only who may read the file is told
const dbFile = panelEnv.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
try {
	accessSync(dbFile, constants.R_OK);
	const Sqlite = createRequire(import.meta.url)('better-sqlite3');
	const problem = problemOf(Sqlite, dbFile);
	ok(
		say('panel veritabanı sağlam', 'the panel database is whole'),
		problem === null,
		problem ? `${problem}: sudo atc restore --latest` : ''
	);
	// a stored setting this release cannot read falls back to its default: named at the panel's start
	const unread = problem === null ? unreadableSettingsOf(Sqlite, dbFile) : [];
	ok(
		say('kayıtlı ayarların hepsi okunuyor', 'every stored setting can be read'),
		unread.length === 0,
		unread.length
			? say(
					`${unread.join(', ')}: varsayılan kullanılıyor; panelde Ayarlar sayfasından yeniden kaydedin`,
					`${unread.join(', ')}: the default is used; save them again on the Settings page of the panel`
				)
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
	say("Node dosyaları root'a ait", 'the files of Node belong to root'),
	nodeDirs.length > 0 && strangers.status === 0 && stranger === '',
	stranger
		? say(
				`${stranger}: "sudo systemctl restart atc-agent" düzeltir`,
				`${stranger}: "sudo systemctl restart atc-agent" puts it right`
			)
		: ''
);
// room for the next update, backup and the database's own writes: by bytes and by file entries
for (const dir of [...new Set(['/', APP_DIR, '/var/lib/atc-server', '/var/backups/atc-server'])]) {
	if (!existsSync(dir)) continue;
	try {
		const problem = spaceProblem(statfsSync(dir));
		ok(say(`boş yer ${dir}`, `free space ${dir}`), problem === null, problem ?? '');
	} catch {
		// not readable for this user
	}
}
// an update whose switch was cut off: the recovery unit puts the earlier release back
const cut = existsSync('/var/lib/atc-server/.update/state');
ok(
	say('yarım kalan güncelleme yok', 'no unfinished update'),
	!cut,
	cut
		? say(
				'sudo systemctl start atc-update-recover.service geri alır',
				'sudo systemctl start atc-update-recover.service takes it back'
			)
		: ''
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
	say('panelin birimlerinden başarısız olan yok', "none of the panel's units has failed"),
	failed.length === 0,
	failed.length
		? say(
				`${failed.join(', ')}: journalctl -u <birim> ile bakın`,
				`${failed.join(', ')}: see journalctl -u <unit>`
			)
		: ''
);
ok(say('caddy.service çalışıyor', 'caddy.service is running'), unitActive('caddy'));
// only where Docker is installed: a server without containers has none to run
if (spawnSync('systemctl', ['cat', 'docker.service'], { stdio: 'ignore' }).status === 0)
	ok(say('docker.service çalışıyor', 'docker.service is running'), unitActive('docker'));
ok(say('atc-agent.service çalışıyor', 'atc-agent.service is running'), unitActive('atc-agent'));
ok(say('atc-panel.service çalışıyor', 'atc-panel.service is running'), unitActive('atc-panel'));
// the agent starts it only when it starts itself: stopped by hand, a panel that hangs is left so
const watchdog = unitActive('atc-watchdog.timer');
ok(
	say('atc-watchdog.timer çalışıyor', 'atc-watchdog.timer is running'),
	watchdog,
	watchdog ? '' : 'sudo systemctl enable --now atc-watchdog.timer'
);
// a timer that runs says nothing about its work: each round leaves its counts behind
if (watchdog && process.getuid?.() === 0) {
	if (!watchdogLooked()) spawnSync('systemctl', ['start', 'atc-watchdog.service']);
	ok(
		say('takılma bekçisi denetliyor', 'the watchdog looks at the panel and the agent'),
		watchdogLooked(),
		'journalctl -u atc-watchdog.service'
	);
}
// with no app under it pm2 rests: the agent stopped it and starts it with the first app
const pm2Rests = existsSync(`${APP_DIR}/pm2-idle`);
ok(
	pm2Rests
		? say('pm2-root.service dinleniyor (uygulama yok)', 'pm2-root.service rests (no apps)')
		: say('pm2-root.service çalışıyor', 'pm2-root.service is running'),
	pm2Rests || unitActive('pm2-root')
);
// written by the unit; without that directory the daemon cannot start any app
const pm2Record = `${APP_DIR}/pm2-release`;
const pm2Release = existsSync(pm2Record) ? readFileSync(pm2Record, 'utf8').trim() : '';
if (!pm2Rests)
	ok(
		say('pm2 sürümü diskte', 'the release pm2 runs from is on the disk'),
		pm2Release !== '' && existsSync(pm2Release),
		pm2Release || say('bilinmiyor', 'unknown')
	);
ok(
	say(`ajan soketi ${socket}`, `agent socket ${socket}`),
	existsSync(socket) && statSync(socket).isSocket()
);
try {
	// deep: the agent of the same version answers and carries out an operation, Caddy runs
	const res = await askPanel(panelAt(port), '/api/health?deep=1', {
		signal: AbortSignal.timeout(15_000)
	});
	const body = res.json();
	const problems = deepProblems(body);
	ok(
		say(`panel sağlığı :${port}`, `panel health :${port}`),
		res.ok && body.ok === true && problems.length === 0,
		problems.length ? problems.join(', ') : JSON.stringify(body)
	);
} catch (e) {
	ok(say(`panel sağlığı :${port}`, `panel health :${port}`), false, e.message);
}
// the agent asks this machine everything the panel will ask; only root may
if (process.getuid?.() === 0) {
	const check = spawnSync(
		process.execPath,
		[`${APP_DIR}/current/build-agent/agent.mjs`, '--check-os'],
		{ encoding: 'utf8', timeout: 120_000, env: { ...process.env, ATC_LANG: language() } }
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
			say(
				'güvenlik duvarı kapalı: uygulamaların kendi portları da dışarıdan açılır; sitenin parolası, IP listesi ve saldırı koruması orada geçmez. Panelde Güvenlik › Güvenlik duvarı sekmesinden açın',
				"the firewall is off: the apps' own ports can be reached from outside too, where the site's password, IP list and attack protection do not apply. Turn it on in the panel under Security › Firewall"
			)
		);
	else if (closed.length > 0)
		notes.push(
			say(
				`güvenlik duvarında ${closed.join(' ve ')} kapalı: panel ve siteler dışarıdan açılmaz. Açmak için: sudo ufw allow 80,443/tcp`,
				`the firewall closes ${closed.join(' and ')}: the panel and the sites cannot be reached from outside. To open them: sudo ufw allow 80,443/tcp`
			)
		);
}
for (const note of notes) console.log(`${say('UYARI', 'WARN')} ${note}`);
process.exit(bad ? 1 : 0);
