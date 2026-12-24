// Prints the health of an installation; exit 1 when something is wrong. Safe to run as any user.
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { APP_DIR, CONF_DIR, readEnv } from './lib/env.mjs';
import { problemOf, unreadableSettingsOf } from './lib/panel-copies.mjs';
import { pendingRestore } from './lib/restore-core.mjs';

const panelEnv = readEnv('panel');
const agentEnv = readEnv('agent');
const socket = agentEnv.AGENT_SOCKET ?? panelEnv.AGENT_SOCKET ?? '/run/atc-server/agent.sock';
const port = panelEnv.PORT ?? '3900';
let bad = 0;
const ok = (label, good, detail = '') => {
	console.log(`${good ? 'OK  ' : 'HATA'} ${label}${detail ? `  (${detail})` : ''}`);
	if (!good) bad++;
};
const unitActive = (u) => {
	try {
		return execFileSync('systemctl', ['is-active', u], { encoding: 'utf8' }).trim() === 'active';
	} catch {
		return false;
	}
};

ok('Node sürümü', process.version.startsWith('v26'), process.version);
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
ok('atc-agent.service çalışıyor', unitActive('atc-agent'));
ok('atc-panel.service çalışıyor', unitActive('atc-panel'));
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
	const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
		signal: AbortSignal.timeout(3000)
	});
	const body = await res.json();
	ok(`panel sağlığı :${port}`, res.ok && body.ok === true, JSON.stringify(body));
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
process.exit(bad ? 1 : 0);
