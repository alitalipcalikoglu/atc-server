// atc pair <name>: a key with which another panel watches this server. The Servers page of that
// panel runs it over SSH (--json); by hand it prints the address and the key to type there.
// --remove takes that key back.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import { CliError, parseArgs } from './lib/cli.mjs';
import { readEnv } from './lib/env.mjs';
import { addPairKey, removePairKey } from './lib/pair-core.mjs';
import { say } from './lib/lang.mjs';

let name, json, remove;
try {
	const args = parseArgs(process.argv.slice(2), { flags: ['--json', '--remove'], positionals: 1 });
	name = args.rest[0];
	json = args.flags.has('--json');
	remove = args.flags.has('--remove');
	if (!/^[A-Za-z0-9._-]{1,40}$/.test(name ?? ''))
		throw new CliError(
			say(
				'öteki sunucunun adını yazın (harf, rakam, nokta, tire; en çok 40 karakter)',
				'give the name of the other server (letters, digits, dot, hyphen; at most 40 characters)'
			)
		);
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(
		`${e.message}\n\n${say('Kullanım (root olarak): atc pair <öteki sunucunun adı> [--json | --remove]', 'Usage (as root): atc pair <name of the other server> [--json | --remove]')}`
	);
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

const panel = readEnv('panel');
const Database = createRequire(import.meta.url)('better-sqlite3');
const db = new Database(panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db', {
	fileMustExist: true
});
db.pragma('busy_timeout = 10000');
if (remove) {
	const gone = removePairKey(db, name);
	db.close();
	console.log(
		gone
			? say(`${name} anahtarı silindi.`, `The key ${name} was deleted.`)
			: say(`${name} adında bir eşleme anahtarı yok.`, `There is no pairing key ${name}.`)
	);
	process.exit(0);
}
const token = addPairKey(db, name);
db.close();

const url = panel.DOMAIN && panel.ORIGIN ? panel.ORIGIN : null;
const file = `${panel.DATA_DIR ?? '/var/lib/atc-server'}/setup-token`;
const setupToken = existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
if (json) console.log(`atc:${JSON.stringify({ token, url, setupToken })}`);
else
	console.log(
		say(
			`Öteki panelde Öteki sunucular › Sunucu ekle… penceresine yazın:
  Panel adresi: ${url ?? panel.ORIGIN ?? `http://${hostname()}`}
  API anahtarı: ${token}
Anahtar bir daha gösterilmez; yalnızca sunucunun durumunu ve uyarılarını okur.`,
			`Type this into Other servers › Add server… of the other panel:
  Panel address: ${url ?? panel.ORIGIN ?? `http://${hostname()}`}
  API key:       ${token}
The key is not shown again; it only reads the state and the warnings of this server.`
		)
	);
