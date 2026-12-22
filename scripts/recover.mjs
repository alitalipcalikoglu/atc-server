// The way back in for whoever has root on the server but cannot get into the panel:
//   password [user]     asks for a new password (never as an argument: others could read it)
//   disable-2fa [user]  switches two-step sign-in off
//   unlock              ends the locks after wrong passwords
//   open-access         takes the panel and SSH out of "VPN only"
//   new-key             changes APP_KEY and encrypts every stored secret again with it
// Each ends with a restart of the panel, which also ends the locks that live in its memory.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { askSecret } from './lib/ask.mjs';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import {
	clearLocks,
	disableTwoFactor,
	findUser,
	openAccess,
	setPassword
} from './lib/recover-core.mjs';
import { changeKey, keyChangePending } from './lib/rekey-core.mjs';

const USAGE = `Kullanım (root olarak):
  recover.mjs password [kullanıcı]     yeni parola belirler
  recover.mjs disable-2fa [kullanıcı]  iki adımlı girişi kapatır
  recover.mjs unlock                   yanlış parola kilitlerini kaldırır
  recover.mjs open-access              panel ve SSH için "Yalnız VPN" kuralını kaldırır
  recover.mjs new-key                  şifreleme anahtarını değiştirir`;
const [command, name] = process.argv.slice(2);
if (!['password', 'disable-2fa', 'unlock', 'open-access', 'new-key'].includes(command)) {
	console.error(USAGE);
	process.exit(1);
}
if (process.getuid?.() !== 0) {
	console.error('Bu komut root yetkisi ister; başına sudo ekleyin.');
	process.exit(1);
}

const panel = readEnv('panel');
const Database = createRequire(import.meta.url)('better-sqlite3');
const db = new Database(panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db', {
	fileMustExist: true
});
db.pragma('busy_timeout = 10000');
db.pragma('foreign_keys = ON');

/** The firewall's share of "VPN only" for SSH, at once: the panel may be what does not work. */
function openSshPorts() {
	const out = execFileSync('sshd', ['-T'], { encoding: 'utf8' });
	const ports = new Set([...out.matchAll(/^(?:port |listenaddress .*:)(\d+)/gm)].map((m) => m[1]));
	for (const port of ports)
		try {
			execFileSync('ufw', ['--force', 'delete', 'deny', `${port}/tcp`], { stdio: 'ignore' });
		} catch {
			// no such rule, or no ufw: the panel takes care of the rest when it starts
		}
}

async function healthy() {
	for (let i = 0; i < 60; i++) {
		const ok = await fetch(`http://127.0.0.1:${panel.PORT ?? '3900'}/api/health`, {
			signal: AbortSignal.timeout(3000)
		}).then(
			(r) => r.ok,
			() => false
		);
		if (ok) return true;
		await new Promise((r) => setTimeout(r, 1000));
	}
	return false;
}

let stopped = false;
try {
	let said;
	if (command === 'password') {
		const user = findUser(db, name);
		const [one, two] = await askSecret(
			`${user.username} için yeni parola: `,
			'Yeni parola (yeniden): '
		);
		if (one !== two) throw new Error('Parolalar aynı değil; hiçbir şey değişmedi.');
		await setPassword(db, user, one);
		said = `${user.username} kullanıcısının parolası değişti; açık oturumları kapandı.`;
	} else if (command === 'disable-2fa') {
		const user = findUser(db, name);
		disableTwoFactor(db, user);
		said = `${user.username} için iki adımlı giriş kapatıldı. Girdikten sonra Ayarlar › Giriş güvenliği sekmesinden yeniden kurun.`;
	} else if (command === 'open-access') {
		const kinds = openAccess(db);
		if (kinds.includes('ssh')) openSshPorts();
		said = kinds.length
			? `"Yalnız VPN" kuralı kaldırıldı: ${kinds.map((k) => (k === 'ssh' ? 'SSH' : 'panel')).join(', ')}.`
			: 'Panel ve SSH için "Yalnız VPN" kuralı yok; panel yeniden başlatılıyor.';
	} else if (command === 'new-key') {
		// the panel would go on writing secrets with the old key
		execFileSync('systemctl', ['stop', 'atc-panel']);
		stopped = true;
		const r = changeKey(db, `${CONF_DIR}/panel.env`);
		said = r.finished
			? 'Yarıda kalan anahtar değişikliği tamamlandı.'
			: `Anahtar değişti; ${r.changed} gizli değer yeniden şifrelendi.`;
		if (r.unreadable.length)
			said += `\nEski anahtarla da açılamayan değerler olduğu gibi bırakıldı: ${r.unreadable.join(', ')}`;
		said +=
			'\nEski yedekler eski anahtarı içerir. Anahtar başkasının eline geçtiyse kayıtlı parola ve belirteçleri de değiştirin.';
	} else {
		clearLocks(db);
		said = 'Giriş kilitleri kaldırıldı.';
	}
	db.close();
	execFileSync('systemctl', ['restart', 'atc-panel']);
	console.log(said);
	if (!(await healthy()))
		throw new Error('Panel yeniden başlatıldı ama yanıt vermiyor: journalctl -u atc-panel -n 100');
} catch (e) {
	console.error(e.message);
	process.exitCode = 1;
	// the database may already hold the new key: started with the old one, the panel could open no
	// secret and would write new ones with the wrong key
	if (command === 'new-key' && keyChangePending(`${CONF_DIR}/panel.env`))
		console.error(
			'Anahtar değişikliği yarıda kaldı; panel başlatılmadı. Aynı komutu (recover.mjs new-key) yeniden çalıştırın: kaldığı yerden tamamlar.'
		);
	else if (stopped) execFileSync('systemctl', ['start', 'atc-panel']);
}
