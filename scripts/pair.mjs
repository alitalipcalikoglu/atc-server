// atc pair <name>: a key with which another panel watches this server. The Servers page of that
// panel runs it over SSH (--json); by hand it prints the address and the key to type there.
// --remove takes that key back.
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { hostname } from 'node:os';
import { CliError, parseArgs } from './lib/cli.mjs';
import { readEnv } from './lib/env.mjs';
import { addPairKey, removePairKey } from './lib/pair-core.mjs';

let name, json, remove;
try {
	const args = parseArgs(process.argv.slice(2), { flags: ['--json', '--remove'], positionals: 1 });
	name = args.rest[0];
	json = args.flags.has('--json');
	remove = args.flags.has('--remove');
	if (!/^[A-Za-z0-9._-]{1,40}$/.test(name ?? ''))
		throw new CliError(
			'öteki sunucunun adını yazın (harf, rakam, nokta, tire; en çok 40 karakter)'
		);
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(
		`${e.message}\n\nKullanım (root olarak): atc pair <öteki sunucunun adı> [--json | --remove]`
	);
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
if (remove) {
	const gone = removePairKey(db, name);
	db.close();
	console.log(gone ? `${name} anahtarı silindi.` : `${name} adında bir eşleme anahtarı yok.`);
	process.exit(0);
}
const token = addPairKey(db, name);
db.close();

const url = panel.DOMAIN && panel.ORIGIN ? panel.ORIGIN : null;
const file = `${panel.DATA_DIR ?? '/var/lib/atc-server'}/setup-token`;
const setupToken = existsSync(file) ? readFileSync(file, 'utf8').trim() : null;
if (json) console.log(`atc:${JSON.stringify({ token, url, setupToken })}`);
else
	console.log(`Öteki panelde Öteki sunucular › Sunucu ekle… penceresine yazın:
  Panel adresi: ${url ?? panel.ORIGIN ?? `http://${hostname()}`}
  API anahtarı: ${token}
Anahtar bir daha gösterilmez; yalnızca sunucunun durumunu ve uyarılarını okur.`);
