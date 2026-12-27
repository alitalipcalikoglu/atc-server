// The arguments of the command-line scripts (scripts/lib/cli.mjs) and the `atc` command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ADMIN_LOCK, CliError, parseArgs, underAdminLock } from './lib/cli.mjs';

const root = join(import.meta.dirname, '..');

test('reads flags, values in both forms and the other words', () => {
	const known = { flags: ['--yes', '--ssl'], values: ['--port', '--domain'], positionals: 1 };
	const a = parseArgs(['copy.db', '--yes', '--port', '3901', '--domain=panel.example'], known);
	assert.deepEqual([...a.flags], ['--yes']);
	assert.deepEqual(a.values, { '--port': '3901', '--domain': 'panel.example' });
	assert.deepEqual(a.rest, ['copy.db']);
	assert.deepEqual(parseArgs([]).rest, []);
});

// regression: an option that was not known was passed over, and `--verfy` restored for real
test('refuses what it does not know, what is there twice and what lacks its value', () => {
	const known = { flags: ['--verify'], values: ['--repo'], positionals: 1 };
	for (const [argv, said] of [
		[['a.db', '--verfy'], /bilinmeyen seçenek: --verfy/],
		[['a.db', 'b.db'], /fazladan argüman: b\.db/],
		[['--verify', '--verify'], /iki kez/],
		[['--repo'], /--repo bir değer ister/],
		[['--repo', '--verify'], /--repo bir değer ister/],
		[['--verify=1'], /değer almaz/],
		[['-x'], /bilinmeyen seçenek: -x/]
	])
		assert.throws(
			() => parseArgs(argv, known),
			(e) => e instanceof CliError && said.test(e.message)
		);
});

test('each script stops on a mistyped option before it does anything', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-cli-'));
	try {
		writeFileSync(join(dir, 'copy.db'), 'not a database');
		const run = (script, ...args) =>
			spawnSync(process.execPath, [join(root, 'scripts', script), ...args], {
				encoding: 'utf8',
				// a lock that is "held": nothing is run again under flock here
				env: {
					...process.env,
					ATC_CONF_DIR: dir,
					BACKUP_DIR: join(dir, 'out'),
					ATC_ADMIN_LOCK_HELD: '1'
				}
			});
		for (const [script, ...args] of [
			['restore.mjs', join(dir, 'copy.db'), '--verfy'],
			['restore.mjs', '--latest', '--list'],
			['restore.mjs', '--snapshot', 'abcd1234'],
			['restore.mjs', '--undo', 'extra'],
			['recover.mjs', 'unlock', 'extra'],
			['recover.mjs', 'pasword'],
			['recover.mjs', 'unlock', '--force'],
			['pair.mjs', 'two', 'words'],
			['setup.mjs', '--yes', '--prot', '3901'],
			['setup.mjs', '--ssl', '--no-ssl'],
			['backup.mjs', '--keep', '3'],
			['logs.mjs', '--help']
		]) {
			const r = run(script, ...args);
			assert.equal(r.status, 1, `${script} ${args.join(' ')}: ${r.stdout}${r.stderr}`);
			assert.match(r.stderr, /Kullanım/, `${script} ${args.join(' ')}`);
		}
		// nothing was made: no backup folder, no work folder
		assert.deepEqual(readdirSync(dir), ['copy.db']);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('runs again under the lock, and not when the caller holds it', () => {
	const calls = [];
	const exits = [];
	const run = (cmd, args, opts) => {
		calls.push([cmd, args, opts.env.ATC_ADMIN_LOCK_HELD]);
		return { status: 75 };
	};
	underAdminLock({ run, env: { ATC_ADMIN_LOCK_HELD: '1' }, exit: (c) => exits.push(c) });
	assert.deepEqual(calls, []);
	underAdminLock({ run, env: {}, exit: (c) => exits.push(c) });
	assert.equal(calls.length, 1);
	assert.equal(calls[0][0], 'flock');
	assert.deepEqual(calls[0][1].slice(0, 5), ['-n', '-E', '75', ADMIN_LOCK, process.execPath]);
	assert.equal(calls[0][2], '1');
	assert.deepEqual(exits, [75]);
});

// regression: the documents wrote `npm run doctor` and `npm run restore`; a server has
// neither npm nor node on its PATH
test("atc runs the scripts of the release in use with the panel's own Node", () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-cmd-'));
	try {
		mkdirSync(join(dir, 'runtime/node/bin'), { recursive: true });
		mkdirSync(join(dir, 'current/scripts'), { recursive: true });
		mkdirSync(join(dir, 'current/install'), { recursive: true });
		writeFileSync(join(dir, 'runtime/node/bin/node'), '#!/bin/sh\necho "node $* in $(pwd)"\n');
		chmodSync(join(dir, 'runtime/node/bin/node'), 0o755);
		for (const s of ['doctor', 'logs', 'backup', 'restore', 'recover', 'pair', 'setup'])
			writeFileSync(join(dir, `current/scripts/${s}.mjs`), '');
		writeFileSync(join(dir, 'current/install/uninstall.sh'), 'echo "uninstall $*"\n');
		const atc = (...args) =>
			spawnSync('bash', [join(root, 'install/atc'), ...args], {
				encoding: 'utf8',
				// no node and no npm on the PATH, as on a server
				env: { PATH: '/usr/bin:/bin', ATC_APP_DIR: dir }
			});
		const restore = atc('restore', '--latest', '--verify');
		assert.equal(restore.status, 0, restore.stderr);
		assert.equal(
			restore.stdout.trim(),
			`node scripts/restore.mjs --latest --verify in ${dir}/current`
		);
		assert.equal(
			atc('recover', 'password', 'admin').stdout.trim(),
			`node scripts/recover.mjs password admin in ${dir}/current`
		);
		assert.equal(atc('uninstall', '--yes').stdout.trim(), 'uninstall --yes');
		assert.equal(atc('help').status, 0);
		for (const bad of [[], ['restroe'], ['../../etc/passwd']]) {
			const r = atc(...bad);
			assert.equal(r.status, 1);
			assert.match(r.stderr, /Kullanım: atc/);
		}
		// an installation without its Node says so instead of "command not found"
		rmSync(join(dir, 'runtime'), { recursive: true });
		assert.match(atc('doctor').stderr, /Node'u bulunamadı/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('restore-check does nothing on a machine nobody named a test machine', () => {
	const env = { ...process.env };
	delete env.ATC_RESTORE_CHECK;
	const r = spawnSync(process.execPath, [join(root, 'scripts/restore-check.mjs')], {
		encoding: 'utf8',
		env: { ...env, ATC_CONF_DIR: '/nonexistent' }
	});
	assert.equal(r.status, 1);
	assert.match(r.stderr, /deneme makinesi/);
});
