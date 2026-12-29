// The way back in for whoever has root on the server but cannot get into the panel:
//   password [user]     asks for a new password (never as an argument: others could read it)
//   disable-2fa [user]  switches two-step sign-in off
//   unlock              ends the locks after wrong passwords
//   open-access         takes the panel and SSH out of "VPN only"
//   new-key             changes APP_KEY and encrypts every stored secret again with it
// Each ends with a restart of the panel, which also ends the locks that live in its memory.
import { setTimeout as sleep } from 'node:timers/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { askSecret } from './lib/ask.mjs';
import { CliError, parseArgs, underAdminLock } from './lib/cli.mjs';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import {
	disableTwoFactor,
	findUser,
	noteKeyChange,
	openAccess,
	panelDoor,
	setPassword,
	sshPorts,
	unlock
} from './lib/recover-core.mjs';
import { makeRoomToOpen } from '../src/lib/shared/node/db-room.ts';
import { askPanel, panelAt } from './lib/panel-http.mjs';
import { localCopies } from './lib/panel-copies.mjs';
import { changeKey, keyChangePending, resealCopies } from './lib/rekey-core.mjs';
import { say } from './lib/lang.mjs';
import { bringUp } from './lib/units.mjs';

const USAGE = say(
	`Kullanım (root olarak):
  atc recover password [kullanıcı]     yeni parola belirler
  atc recover disable-2fa [kullanıcı]  iki adımlı girişi kapatır
  atc recover unlock                   yanlış parola kilitlerini kaldırır
  atc recover open-access              panel ve SSH için "Yalnız VPN" kuralını kaldırır
  atc recover new-key                  şifreleme anahtarını değiştirir`,
	`Usage (as root):
  atc recover password [user]     sets a new password
  atc recover disable-2fa [user]  switches two-step sign-in off
  atc recover unlock              ends the locks after wrong passwords
  atc recover open-access         takes the "VPN only" rule off the panel and SSH
  atc recover new-key             changes the encryption key`
);
let command, name;
try {
	const args = parseArgs(process.argv.slice(2), { positionals: 2 });
	[command, name] = args.rest;
	if (!['password', 'disable-2fa', 'unlock', 'open-access', 'new-key'].includes(command))
		throw new CliError(
			command
				? say(`bilinmeyen komut: ${command}`, `unknown command: ${command}`)
				: say('komut yazılmadı', 'no command given')
		);
	if (name !== undefined && !['password', 'disable-2fa'].includes(command))
		throw new CliError(say(`fazladan argüman: ${name}`, `one argument too many: ${name}`));
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(`${e.message}\n\n${USAGE}`);
	process.exit(1);
}
if (process.getuid?.() !== 0) {
	console.error(
		say(
			'Bu komut root yetkisi ister; başına sudo ekleyin.',
			'This command needs root; put sudo in front of it.'
		)
	);
	process.exit(1);
}

// One installation, update, restore or recovery at a time: an update taken back while the key was
// being changed put the old configuration over the new key, for good.
underAdminLock();

const panel = readEnv('panel');
const Database = createRequire(import.meta.url)('better-sqlite3');
const dbFile = panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
// on a full disk the database opens only with the room kept beside it for that
makeRoomToOpen(dbFile);
const db = new Database(dbFile, { fileMustExist: true });
db.pragma('busy_timeout = 10000');
db.pragma('foreign_keys = ON');

/**
 * The firewall's share of "VPN only" for SSH, at once: the panel may be what does not work. Every
 * time, whatever the database says: a run that stopped half way had removed the rule there, and the
 * next one left the port closed.
 */
function openSshPorts() {
	const said = spawnSync('sshd', ['-T'], { encoding: 'utf8' });
	const dir = '/etc/ssh/sshd_config.d';
	const files = ['/etc/ssh/sshd_config']
		.concat(existsSync(dir) ? readdirSync(dir).map((f) => `${dir}/${f}`) : [])
		.map((f) => {
			try {
				return readFileSync(f, 'utf8');
			} catch {
				return '';
			}
		})
		.join('\n');
	for (const port of sshPorts(said.status === 0 ? said.stdout : null, files))
		// no such rule, or no ufw: the panel takes care of the rest when it starts
		spawnSync('ufw', ['--force', 'delete', 'deny', `${port}/tcp`], { stdio: 'ignore' });
}

/** The status of the panel's own address, asked through Caddy from this server; null: no answer. */
function doorStatus() {
	const domain = panel.DOMAIN ?? '';
	const secure = /^(true|1)$/.test(panel.SESSION_SECURE ?? (domain ? 'true' : 'false'));
	const url = `${secure ? 'https' : 'http'}://${domain || '127.0.0.1'}/login`;
	const r = spawnSync(
		'curl',
		[
			...['-sk', '-o', '/dev/null', '-m', '5', '-w', '%{http_code}'],
			...(domain ? ['--resolve', `${domain}:${secure ? 443 : 80}:127.0.0.1`] : []),
			url
		],
		{ encoding: 'utf8' }
	);
	const code = Number(r.stdout);
	return Promise.resolve(r.status === 0 && code > 0 ? code : null);
}

async function healthy() {
	for (let i = 0; i < 60; i++) {
		const ok = await askPanel(panelAt(panel.PORT ?? 3900), '/api/health', {
			signal: AbortSignal.timeout(3000)
		}).then(
			(r) => r.ok,
			() => false
		);
		if (ok) return true;
		await sleep(1000);
	}
	return false;
}

let stopped = false;
try {
	let said;
	if (command === 'password') {
		const user = findUser(db, name);
		const [one, two] = await askSecret(
			say(`${user.username} için yeni parola: `, `New password for ${user.username}: `),
			say('Yeni parola (yeniden): ', 'New password (again): ')
		);
		if (one !== two)
			throw new Error(
				say(
					'Parolalar aynı değil; hiçbir şey değişmedi.',
					'The passwords are not the same; nothing was changed.'
				)
			);
		await setPassword(db, user, one);
		said = say(
			`${user.username} kullanıcısının parolası değişti; açık oturumları kapandı, geçiş anahtarları silindi.`,
			`The password of ${user.username} was changed; open sessions were ended and the passkeys removed.`
		);
	} else if (command === 'disable-2fa') {
		const user = findUser(db, name);
		disableTwoFactor(db, user);
		said = say(
			`${user.username} için iki adımlı giriş kapatıldı. Girdikten sonra Ayarlar › Giriş güvenliği sekmesinden yeniden kurun.`,
			`Two-step sign-in is off for ${user.username}. After signing in, set it up again under Settings › Sign-in security.`
		);
	} else if (command === 'open-access') {
		openSshPorts();
		const kinds = openAccess(db);
		said = kinds.length
			? say(
					`"Yalnız VPN" kuralı kaldırıldı: ${kinds.map((k) => (k === 'ssh' ? 'SSH' : 'panel')).join(', ')}.`,
					`The "VPN only" rule was removed: ${kinds.map((k) => (k === 'ssh' ? 'SSH' : 'panel')).join(', ')}.`
				)
			: say(
					'Panel ve SSH için "Yalnız VPN" kuralı yok; panel yeniden başlatılıyor.',
					'There is no "VPN only" rule for the panel and SSH; the panel is being restarted.'
				);
	} else if (command === 'new-key') {
		// the panel would go on writing secrets with the old key
		execFileSync('systemctl', ['stop', 'atc-panel']);
		stopped = true;
		const r = changeKey(db, `${CONF_DIR}/panel.env`);
		noteKeyChange(db, r.changed);
		said = r.finished
			? say(
					'Yarıda kalan anahtar değişikliği tamamlandı.',
					'The unfinished change of the key was completed.'
				)
			: say(
					`Anahtar değişti; ${r.changed} gizli değer yeniden şifrelendi.`,
					`The key was changed; secrets encrypted again: ${r.changed}.`
				);
		// the copies of the database that carry no key of their own follow the key
		const key = readEnv('panel').APP_KEY;
		if (panel.APP_KEY && key && key !== panel.APP_KEY) {
			const copies = localCopies({
				backupDir: process.env.BACKUP_DIR ?? '/var/backups/atc-server',
				dataDir: panel.DATA_DIR ?? '/var/lib/atc-server'
			})
				.map((c) => c.path)
				.filter((p) => p.endsWith('.db'));
			const c = resealCopies(Database, copies, panel.APP_KEY, key);
			if (c.done.length)
				said += say(
					`\nVeritabanının ${c.done.length} kopyası da yeni anahtarla yazıldı.`,
					`\nCopies of the database written with the new key too: ${c.done.length}.`
				);
			if (c.failed.length)
				said += say(
					`\nŞu kopyalar açılamadı ve eski anahtarla kaldı (geri yüklenirse gizli değerleri açılmaz): ${c.failed.join(', ')}`,
					`\nThese copies could not be opened and keep the old key (restored, their secrets do not open): ${c.failed.join(', ')}`
				);
		}
		if (r.unreadable.length)
			said += say(
				`\nEski anahtarla da açılamayan değerler olduğu gibi bırakıldı: ${r.unreadable.join(', ')}`,
				`\nValues the old key does not open either were left as they are: ${r.unreadable.join(', ')}`
			);
		said += say(
			'\nEski yedek arşivleri ve depolardaki yedekler eski anahtarı kendi içinde taşır. Anahtar başkasının eline geçtiyse kayıtlı parola ve belirteçleri de değiştirin.',
			'\nOlder backup archives and the backups in repositories carry the old key in them. If somebody else got hold of the key, change the stored passwords and tokens too.'
		);
	} else {
		unlock(db);
		said = say('Giriş kilitleri kaldırıldı.', 'The sign-in locks were removed.');
	}
	db.close();
	bringUp('restart', ['atc-panel']);
	console.log(said);
	if (!(await healthy()))
		throw new Error(
			say(
				'Panel yeniden başlatıldı ama yanıt vermiyor: journalctl -u atc-panel -n 100',
				'The panel was restarted but does not answer: journalctl -u atc-panel -n 100'
			)
		);
	if (command === 'open-access') {
		const door = await panelDoor({
			status: doorStatus,
			agentActive: () => spawnSync('systemctl', ['is-active', '--quiet', 'atc-agent']).status === 0,
			restartAgent: () => bringUp('restart', ['atc-agent']),
			restartPanel: () => bringUp('restart', ['atc-panel']),
			wait: (ms) => sleep(ms)
		});
		if (door === 'closed')
			throw new Error(
				say(
					'Kural veritabanından kaldırıldı ama panelin adresi hâlâ 403 veriyor: Caddy yeni yapılandırmayı almadı. Bakın: systemctl status atc-agent caddy; journalctl -u atc-panel -n 50',
					"The rule was removed from the database, but the panel's address still answers 403: Caddy did not take the new configuration. See: systemctl status atc-agent caddy; journalctl -u atc-panel -n 50"
				)
			);
		if (door === 'unknown')
			console.error(
				say(
					'Uyarı: panelin adresi bu sunucudan denenemedi (Caddy yanıt vermiyor); dışarıdan erişimi siz deneyin.',
					"Warning: the panel's address could not be tried from this server (Caddy does not answer); try the access from outside yourself."
				)
			);
	}
} catch (e) {
	console.error(e.message);
	process.exitCode = 1;
	// the database may already hold the new key: started with the old one, the panel could open no
	// secret and would write new ones with the wrong key
	if (command === 'new-key' && keyChangePending(`${CONF_DIR}/panel.env`))
		console.error(
			say(
				'Anahtar değişikliği yarıda kaldı; panel başlatılmadı. Aynı komutu (atc recover new-key) yeniden çalıştırın: kaldığı yerden tamamlar.',
				'The change of the key stopped half way; the panel was not started. Run the same command (atc recover new-key) again: it goes on where it stopped.'
			)
		);
	else if (stopped) bringUp('start', ['atc-panel']);
}
