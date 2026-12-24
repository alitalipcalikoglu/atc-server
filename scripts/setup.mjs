// Turkish setup interview. Writes /etc/atc-server/{panel,agent}.env and /etc/caddy/atc.json.
// Every answer defaults to the current value; secrets are generated once; --yes / non-TTY asks nothing.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
	chownSync,
	chmodSync,
	renameSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { needsStartConfig, panelOnlyConfig, panelOrigin } from './lib/caddy-start.mjs';
import { CONF_DIR, readEnv, sessionSecure } from './lib/env.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
	const i = args.indexOf(name);
	if (i >= 0) return args[i + 1];
	const eq = args.find((a) => a.startsWith(name + '='));
	return eq ? eq.slice(name.length + 1) : undefined;
};
const has = (name) => args.includes(name);
const INSTALL = has('--install');
const YES = has('--yes') || !process.stdin.isTTY;
const DATA_DIR = process.env.DATA_DIR ?? '/var/lib/atc-server';
const PANEL_USER = 'atc-panel';

if (has('--print-setup-token')) {
	const panel = readEnv('panel');
	const file = `${panel.DATA_DIR ?? DATA_DIR}/setup-token`;
	if (!existsSync(file)) {
		console.log('Kurulum sihirbazı tamamlanmış; kurulum anahtarı yok.');
	} else {
		const token = readFileSync(file, 'utf8').trim();
		console.log(
			'\nKurulum sihirbazı: %s/setup',
			panel.ORIGIN ?? `http://127.0.0.1:${panel.PORT ?? 3900}`
		);
		console.log('Kurulum anahtarı:  %s\n', token);
	}
	process.exit(0);
}

if (process.getuid?.() !== 0) {
	console.error('Bu komut root yetkisi ister: sudo npm run setup');
	process.exit(1);
}

const panel = readEnv('panel');
const agentEnv = readEnv('agent');

function primaryIp() {
	for (const list of Object.values(networkInterfaces()))
		for (const n of list ?? []) if (n.family === 'IPv4' && !n.internal) return n.address;
	return '127.0.0.1';
}
function hostFromUrl(v) {
	const s = String(v ?? '').trim();
	if (!s) return '';
	try {
		return new URL(s.includes('://') ? s : `http://${s}`).hostname.toLowerCase();
	} catch {
		return '';
	}
}

// ---- answers -----------------------------------------------------------------------------------
/** What the file says so far; a value that means nothing is asked again, with the usual default. */
function savedSsl(value, otherwise) {
	try {
		return sessionSecure(value, otherwise);
	} catch {
		return otherwise;
	}
}
let port = Number(flag('--port') ?? panel.PORT ?? 3900);
let domain = flag('--domain') !== undefined ? hostFromUrl(flag('--domain')) : (panel.DOMAIN ?? '');
let ssl = has('--ssl')
	? true
	: has('--no-ssl')
		? false
		: savedSsl(panel.SESSION_SECURE, Boolean(domain));
let backupCron = flag('--backup-cron') ?? panel.BACKUP_CRON ?? '0 3 * * *';

if (!YES) {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const ask = async (q, def) => {
		const a = (await rl.question(`${q} [${def === '' ? 'yok' : def}]: `)).trim();
		return a === '' ? def : a;
	};
	console.log('\nATC Server kurulum ayarları. Enter mevcut değeri korur.\n');
	port = Number(await ask('Panel portu (yalnız 127.0.0.1, dışarıya Caddy açar)', port));
	domain = hostFromUrl(await ask('Alan adı (boşsa panel sunucunun IP adresinden açılır)', domain));
	ssl = /^e/i.test(
		await ask(
			domain
				? 'SSL (HTTPS) var mı? (evet/hayır)'
				: 'Alan adı olmadan HTTPS açılsın mı? Sertifikayı Caddy kendisi imzalar, tarayıcı ilk açılışta uyarır (evet/hayır)',
			ssl ? 'evet' : 'hayır'
		)
	);
	backupCron = await ask('Yedek zamanı (cron)', backupCron);
	rl.close();
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
	console.error(`Geçersiz port: ${port}`);
	process.exit(1);
}
const origin = panelOrigin({ domain, ssl, saved: panel.ORIGIN, primary: primaryIp() });
const appKey = panel.APP_KEY ?? randomBytes(32).toString('base64');

// ---- write env files ---------------------------------------------------------------------------
const gid = Number(
	execFileSync('getent', ['group', PANEL_USER], { encoding: 'utf8' }).split(':')[2]
);
mkdirSync(CONF_DIR, { recursive: true, mode: 0o750 });
const writeEnv = (name, lines, mode, group) => {
	const file = `${CONF_DIR}/${name}.env`;
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, lines.join('\n') + '\n', { mode });
	chownSync(tmp, 0, group);
	chmodSync(tmp, mode);
	renameSync(tmp, file);
};
writeEnv(
	'panel',
	[
		'# ATC Server panel. Written by `npm run setup`; re-run it instead of editing by hand.',
		'NODE_ENV=production',
		`PORT=${port}`,
		'HOST=127.0.0.1',
		`ORIGIN=${origin}`,
		`DOMAIN=${domain}`,
		`SESSION_SECURE=${ssl}`,
		`DATA_DIR=${DATA_DIR}`,
		`DATABASE_URL=${DATA_DIR}/panel.db`,
		`AGENT_SOCKET=/run/atc-server/agent.sock`,
		`APP_KEY=${appKey}`,
		`BACKUP_CRON=${backupCron}`,
		`LOG_LEVEL=${panel.LOG_LEVEL ?? 'info'}`,
		"# the visitor's address, as Caddy passes it on (server/client-address.mjs)",
		'ADDRESS_HEADER=x-forwarded-for',
		'XFF_DEPTH=1'
	],
	0o640,
	gid
);
writeEnv(
	'agent',
	[
		'# ATC Server root agent. Written by `npm run setup`.',
		'AGENT_SOCKET=/run/atc-server/agent.sock',
		`AGENT_SOCKET_GID=${gid}`,
		`LOG_LEVEL=${agentEnv.LOG_LEVEL ?? 'info'}`
	],
	0o600,
	0
);

// ---- Caddy: only a start configuration; a file that already serves this panel also has its sites --
const CADDY_FILE = '/etc/caddy/atc.json';
let caddyFile = null;
try {
	caddyFile = readFileSync(CADDY_FILE, 'utf8');
} catch {
	/* first install */
}
if (needsStartConfig(caddyFile, { port, domain, ssl }, panel)) {
	mkdirSync('/etc/caddy', { recursive: true });
	const caddy = panelOnlyConfig({ port, domain, ssl, address: new URL(origin).hostname });
	writeFileSync(`${CADDY_FILE}.tmp`, JSON.stringify(caddy, null, 2) + '\n', { mode: 0o644 });
	renameSync(`${CADDY_FILE}.tmp`, CADDY_FILE);
}
if (!INSTALL) {
	for (const u of ['atc-panel', 'caddy']) {
		try {
			execFileSync('systemctl', ['is-active', '--quiet', u]);
			execFileSync('systemctl', [u === 'caddy' ? 'reload' : 'restart', u]);
		} catch {
			/* not running yet */
		}
	}
}

console.log(
	`\nÖzet: ${origin} → 127.0.0.1:${port} (Caddy${domain && ssl ? ', otomatik SSL' : domain ? ', HTTP' : ssl ? ", IP üzerinden HTTPS, Caddy'nin kendi sertifikası" : ', IP üzerinden HTTP'}), yedek: ${backupCron}`
);
if (!domain && !ssl)
	console.log(
		"Uyarı: alan adı yok ve HTTPS kapalı; parola ve oturum çerezi düz metin gider, çerez bu adresin bütün portlarına gönderilir. İnternete açmadan önce alan adı verin ya da panelde Siteler › Panel adresi sekmesinden alan adı olmadan HTTPS'i açın."
	);
if (!domain && ssl)
	console.log(
		'Not: sertifikayı Caddy kendisi imzalar; tarayıcı ilk açılışta uyarır. Kök sertifikayı panelde Siteler › Panel adresi sekmesinden indirip cihazınıza güvenilir olarak ekleyebilirsiniz.'
	);
if (domain && !ssl)
	console.log('Uyarı: alan adı var ama SSL kapalı; oturum çerezleri düz metin gider.');
