// Setup interview, in Turkish or English. Writes /etc/atc-server/{panel,agent}.env and /etc/caddy/atc.json.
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
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { needsStartConfig, panelOnlyConfig, panelOrigin } from './lib/caddy-start.mjs';
import { CliError, parseArgs, underAdminLock } from './lib/cli.mjs';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import { agentEnvLines, firstAnswers, hostFromUrl, panelEnvLines } from './lib/setup-answers.mjs';
import { isPrivateIpv4, primaryAddress } from './lib/reach.mjs';
import { savedBackupCron, secretsWithoutKey } from './lib/setup-core.mjs';
import { isValidCron } from '../src/lib/server/platform/cron.ts';
import { language, say, useLanguage } from './lib/lang.mjs';

// the language first: what is wrong with another option is said in it
const langAt = process.argv.findIndex((a) => a === '--lang' || a.startsWith('--lang='));
const lang =
	langAt < 0 ? language() : (process.argv[langAt].split('=')[1] ?? process.argv[langAt + 1]);
let args;
try {
	if (!useLanguage(lang))
		throw new CliError(say('--lang tr ya da en olmalı', '--lang is either tr or en'));
	args = parseArgs(process.argv.slice(2), {
		flags: ['--install', '--yes', '--print-setup-token', '--ssl', '--no-ssl', '--new-key'],
		// (--origin: older installers pass it on; the address comes from the domain)
		values: ['--port', '--domain', '--backup-cron', '--origin', '--lang']
	});
	if (args.flags.has('--ssl') && args.flags.has('--no-ssl'))
		throw new CliError(
			say('--ssl ile --no-ssl birlikte yazılamaz', '--ssl and --no-ssl cannot be given together')
		);
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(
		`${e.message}\n\n${say('Kullanım: atc setup [--yes] [--port <n>] [--domain <ad>]', 'Usage: atc setup [--yes] [--port <n>] [--domain <name>]')} [--ssl | --no-ssl] [--lang tr|en] [--backup-cron "<cron>"] [--new-key] | --print-setup-token`
	);
	process.exit(1);
}
const flag = (name) => args.values[name];
const has = (name) => args.flags.has(name);
const INSTALL = has('--install');
const YES = has('--yes') || !process.stdin.isTTY;
const DEFAULT_DATA_DIR = '/var/lib/atc-server';
const PANEL_USER = 'atc-panel';

if (has('--print-setup-token')) {
	const panel = readEnv('panel');
	const file = `${panel.DATA_DIR ?? process.env.DATA_DIR ?? DEFAULT_DATA_DIR}/setup-token`;
	if (!existsSync(file)) {
		console.log(
			say(
				'Kurulum sihirbazı tamamlanmış; kurulum anahtarı yok.',
				'The setup wizard was finished; there is no setup key.'
			)
		);
	} else {
		const token = readFileSync(file, 'utf8').trim();
		const port = panel.PORT ?? 3900;
		const origin = new URL(panel.ORIGIN ?? `http://127.0.0.1:${port}`);
		console.log(say('\nKurulum sihirbazı: %s/setup', '\nSetup wizard: %s/setup'), origin.origin);
		console.log(say('Kurulum anahtarı:  %s\n', 'Setup key:    %s\n'), token);
		const inner = isIPv4(origin.hostname) && isPrivateIpv4(origin.hostname);
		if (inner)
			console.log(
				say(
					`${origin.hostname} sunucunun iç ağdaki adresidir. İnternetten bağlanıyorsanız yerine sunucunun genel IP adresini yazın (sağlayıcınızın panelinde görünür).\n`,
					`${origin.hostname} is the address of the server inside its network. If you connect from the internet, use its public IP address instead (your provider's panel shows it).\n`
				)
			);
		if (origin.protocol === 'http:')
			console.log(
				say(
					'Bu adres şifresizdir: belirleyeceğiniz parola ağda açık gider. Şifreli açmak için kendi bilgisayarınızda şunu çalıştırın:\n' +
						`  ssh -L ${port}:127.0.0.1:${port} <kullanıcı>@${inner ? '<sunucunun genel adresi>' : origin.hostname}\n` +
						`ve tarayıcıda http://localhost:${port}/setup adresini açın.\n`,
					'This address is not encrypted: the password you choose travels in the clear. To open it encrypted, run this on your own computer:\n' +
						`  ssh -L ${port}:127.0.0.1:${port} <user>@${inner ? "<the server's public address>" : origin.hostname}\n` +
						`and open http://localhost:${port}/setup in the browser.\n`
				)
			);
	}
	process.exit(0);
}

if (process.getuid?.() !== 0) {
	console.error(
		say('Bu komut root yetkisi ister: sudo atc setup', 'This command needs root: sudo atc setup')
	);
	process.exit(1);
}
// one installation, update, restore or setup at a time (the installer that runs this holds the lock)
underAdminLock();

const panel = readEnv('panel');
const agentEnv = readEnv('agent');

// where the data is: what the file says stays when the environment names no other place
const DATA_DIR = process.env.DATA_DIR ?? panel.DATA_DIR ?? DEFAULT_DATA_DIR;

// ---- answers -----------------------------------------------------------------------------------
let { port, domain, ssl, backupCron } = firstAnswers({ flag, has }, panel);
const Database = createRequire(import.meta.url)('better-sqlite3');
const DB_FILE = panel.DATABASE_URL ?? `${DATA_DIR}/panel.db`;
// A plan saved on the Backups page is what runs: the answer here changed nothing and the summary
// showed it all the same. Then it is not asked, and said where it is changed.
const planCron = savedBackupCron(Database, DB_FILE);
if (planCron !== null) backupCron = panel.BACKUP_CRON ?? '0 3 * * *';
else if (!isValidCron(backupCron)) {
	if (flag('--backup-cron') !== undefined) {
		console.error(
			say(
				`Geçersiz yedek zamanı: "${backupCron}". Beş alanlı cron yazın, örneğin "0 3 * * *".`,
				`Invalid backup time: "${backupCron}". Give a cron expression of five fields, for example "0 3 * * *".`
			)
		);
		process.exit(1);
	}
	backupCron = '0 3 * * *';
}

// A configuration that lost its key while the database holds secrets written with it: a new key
// would start a healthy panel that can open none of them. The key is in the backups.
if (!panel.APP_KEY && !has('--new-key')) {
	const secrets = secretsWithoutKey(Database, DB_FILE);
	if (secrets > 0) {
		console.error(
			say(
				`${CONF_DIR}/panel.env içinde APP_KEY yok, veritabanında ise bu anahtarla şifrelenmiş ${secrets} gizli değer var.\n` +
					'Yeni bir anahtar yazılırsa bu değerlerin hiçbiri açılamaz. Anahtarı bir yedekten geri alın:\n' +
					'  sudo atc restore --list      (bu sunucudaki kopyalar)\n' +
					'  sudo atc restore --latest    (en yeni sağlam kopya, anahtarıyla birlikte)\n' +
					'Anahtar gerçekten kayıpsa ve yeni anahtarla sürdürmek istiyorsanız: sudo atc setup --new-key\n' +
					'(kayıtlı parola, belirteç ve anahtarları panelde yeniden girmeniz gerekir).',
				`${CONF_DIR}/panel.env has no APP_KEY, while the database holds secrets encrypted with it (${secrets}).\n` +
					'With a new key none of them could be opened. Take the key back from a backup:\n' +
					'  sudo atc restore --list      (the copies on this server)\n' +
					'  sudo atc restore --latest    (the newest whole copy, with its key)\n' +
					'If the key is really lost and you want to go on with a new one: sudo atc setup --new-key\n' +
					'(you will have to enter stored passwords, tokens and keys in the panel again).'
			)
		);
		process.exit(1);
	}
}

if (!YES) {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const ask = async (q, def) => {
		const a = (await rl.question(`${q} [${def === '' ? say('yok', 'none') : def}]: `)).trim();
		return a === '' ? def : a;
	};
	console.log(
		say(
			'\nATC Server kurulum ayarları. Enter mevcut değeri korur.\n',
			'\nATC Server installation settings. Enter keeps the present value.\n'
		)
	);
	port = Number(
		await ask(
			say(
				'Panel portu (yalnız 127.0.0.1, dışarıya Caddy açar)',
				'Panel port (127.0.0.1 only, Caddy opens it to the outside)'
			),
			port
		)
	);
	domain = hostFromUrl(
		await ask(
			say(
				'Alan adı (boşsa panel sunucunun IP adresinden açılır)',
				"Domain (empty: the panel opens at the server's IP address)"
			),
			domain
		)
	);
	// (evet, yes)
	ssl = /^[ey]/i.test(
		await ask(
			domain
				? say('SSL (HTTPS) var mı? (evet/hayır)', 'SSL (HTTPS)? (yes/no)')
				: say(
						'Alan adı olmadan HTTPS açılsın mı? Sertifikayı Caddy kendisi imzalar, tarayıcı ilk açılışta uyarır (evet/hayır)',
						'HTTPS without a domain? Caddy signs the certificate itself, the browser warns the first time (yes/no)'
					),
			ssl ? say('evet', 'yes') : say('hayır', 'no')
		)
	);
	if (planCron === null)
		for (;;) {
			const answer = await ask(say('Yedek zamanı (cron)', 'Backup time (cron)'), backupCron);
			if (isValidCron(answer)) {
				backupCron = answer.trim();
				break;
			}
			console.log(
				say(
					`  Geçersiz: "${answer}". Beş alan yazın, örneğin "0 3 * * *".`,
					`  Invalid: "${answer}". Give five fields, for example "0 3 * * *".`
				)
			);
		}
	rl.close();
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
	console.error(say(`Geçersiz port: ${port}`, `Invalid port: ${port}`));
	process.exit(1);
}
const origin = panelOrigin({
	domain,
	ssl,
	saved: panel.ORIGIN,
	primary: primaryAddress(networkInterfaces())
});
const appKey = panel.APP_KEY ?? randomBytes(32).toString('base64');

// ---- write env files ---------------------------------------------------------------------------
const gid = Number(
	execFileSync('getent', ['group', PANEL_USER], { encoding: 'utf8' }).split(':')[2]
);
mkdirSync(CONF_DIR, { recursive: true, mode: 0o751 });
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
	panelEnvLines(
		{ port, origin, domain, ssl, appKey, backupCron, dataDir: DATA_DIR, lang: language() },
		panel
	),
	0o640,
	gid
);
writeEnv('agent', agentEnvLines({ gid }, agentEnv), 0o600, 0);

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
	`\n${say('Özet', 'Summary')}: ${origin} → 127.0.0.1:${port} (Caddy${domain && ssl ? say(', otomatik SSL', ', automatic SSL') : domain ? ', HTTP' : ssl ? say(", IP üzerinden HTTPS, Caddy'nin kendi sertifikası", ", HTTPS over the IP address, Caddy's own certificate") : say(', IP üzerinden HTTP', ', HTTP over the IP address')}), ${say('yedek', 'backup')}: ${backupCron}`
);
console.log(
	planCron !== null
		? say(
				`Yedek zamanı panelde kayıtlı (${planCron}); Yedekler sayfasındaki Zamanlama bölümünden değiştirilir.`,
				`The backup time is stored in the panel (${planCron}); change it under Schedule on the Backups page.`
			)
		: say(
				`Yedek zamanı: ${backupCron} (panelde Yedekler sayfasındaki Zamanlama bölümünden değiştirilebilir).`,
				`Backup time: ${backupCron} (can be changed under Schedule on the Backups page of the panel).`
			)
);
if (!domain && !ssl)
	console.log(
		say(
			"Uyarı: alan adı yok ve HTTPS kapalı; parola ve oturum çerezi düz metin gider, çerez bu adresin bütün portlarına gönderilir. İnternete açmadan önce alan adı verin ya da panelde Siteler › Panel adresi sekmesinden alan adı olmadan HTTPS'i açın.",
			'Warning: no domain and HTTPS is off; the password and the session cookie travel in the clear, and the cookie goes to every port of this address. Before you open the server to the internet, set a domain, or turn on HTTPS without a domain in the panel under Sites › Panel address.'
		)
	);
if (!domain && ssl)
	console.log(
		say(
			'Not: sertifikayı Caddy kendisi imzalar; tarayıcı ilk açılışta uyarır. Kök sertifikayı panelde Siteler › Panel adresi sekmesinden indirip cihazınıza güvenilir olarak ekleyebilirsiniz.',
			'Note: Caddy signs the certificate itself; the browser warns the first time. You can download the root certificate in the panel under Sites › Panel address and add it to your device as trusted.'
		)
	);
if (domain && !ssl)
	console.log(
		say(
			'Uyarı: alan adı var ama SSL kapalı; oturum çerezleri düz metin gider.',
			'Warning: there is a domain but SSL is off; session cookies travel in the clear.'
		)
	);
