// Consistent SQLite copy (VACUUM INTO) + config files → /var/backups/atc-server/atc-<ts>.tar.gz. Keeps the last 14.
import {
	closeSync,
	fsyncSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CliError, parseArgs } from './lib/cli.mjs';
import { CONF_DIR, readEnv } from './lib/env.mjs';
import { keepOf } from './lib/panel-copies.mjs';
import { SENSITIVE_PATHS } from '../src/lib/shared/sensitive-paths.ts';
import { say } from './lib/lang.mjs';

try {
	parseArgs(process.argv.slice(2));
} catch (e) {
	if (!(e instanceof CliError)) throw e;
	console.error(
		`${e.message}\n\n${say('Kullanım: atc backup   (seçenek almaz; yer: BACKUP_DIR, saklanan sayı: BACKUP_KEEP)', 'Usage: atc backup   (no options; folder: BACKUP_DIR, number kept: BACKUP_KEEP)')}`
	);
	process.exit(1);
}

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const panel = readEnv('panel');
const db = panel.DATABASE_URL ?? '/var/lib/atc-server/panel.db';
const outDir = process.env.BACKUP_DIR ?? '/var/backups/atc-server';
const keep = keepOf(process.env.BACKUP_KEEP);
if (keep === null) {
	console.error(
		say(
			`BACKUP_KEEP 1 ya da daha büyük bir tam sayı olmalı: "${process.env.BACKUP_KEEP}"`,
			`BACKUP_KEEP must be a whole number, 1 or more: "${process.env.BACKUP_KEEP}"`
		)
	);
	process.exit(1);
}

mkdirSync(outDir, { recursive: true, mode: 0o750 });
// What a run that was killed left behind: its work folder (the configuration with the key of the
// panel in it) and an archive cut short.
for (const f of readdirSync(outDir))
	if (/^\.work-/.test(f) || /\.tar\.gz\.part$/.test(f))
		rmSync(join(outDir, f), { recursive: true, force: true });
// The work folder lies beside the archive, readable by root alone, never under the temporary
// folder of the system: on Debian 13 that one is kept in memory, where the copy of the database
// took its whole size of RAM, and a run that was killed left the key of the panel there until the
// next boot.
const work = mkdtempSync(join(outDir, '.work-'));
try {
	const src = new Database(db, { readonly: true });
	src.exec(`VACUUM INTO '${join(work, 'panel.db').replace(/'/g, "''")}'`);
	src.close();
	execFileSync('cp', ['-a', CONF_DIR, join(work, 'etc')]);
	// the same files every backup leaves out (registry logins in the clear)
	for (const p of SENSITIVE_PATHS)
		if (p.startsWith('/etc/atc-server/'))
			rmSync(join(work, 'etc', p.slice('/etc/atc-server/'.length)), {
				recursive: true,
				force: true
			});
	const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
	const out = join(outDir, `atc-${ts}.tar.gz`);
	// under another name until all of it is on the disk: a file named like an archive is one
	const part = `${out}.part`;
	closeSync(openSync(part, 'w', 0o600));
	try {
		execFileSync('tar', ['-czf', part, '-C', work, 'panel.db', 'etc']);
		// read back before it gets the name of an archive: one cut short by a full disk is none
		const names = execFileSync('tar', ['-tzf', part], {
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024
		});
		if (!names.split('\n').includes('panel.db')) throw new Error('the archive lacks the database');
		const fd = openSync(part, 'r');
		fsyncSync(fd);
		closeSync(fd);
		renameSync(part, out);
	} catch (e) {
		// not left for the next run to find: it would count among the copies until then
		rmSync(part, { force: true });
		throw e;
	}
	console.log(
		say(
			`Yedek alındı: ${out} (${Math.round(statSync(out).size / 1024)} KB)`,
			`Backed up: ${out} (${Math.round(statSync(out).size / 1024)} KB)`
		)
	);
	const old = readdirSync(outDir)
		.filter((f) => /^atc-\d+T\d+\.tar\.gz$/.test(f))
		.sort()
		.reverse()
		.slice(keep);
	for (const f of old) unlinkSync(join(outDir, f));
	if (old.length)
		console.log(say(`Eski yedek silindi: ${old.length}`, `Old backups deleted: ${old.length}`));
} finally {
	rmSync(work, { recursive: true, force: true });
}
