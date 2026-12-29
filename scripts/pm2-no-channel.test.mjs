// What the daemon of pm2 loads first (install/pm2-no-channel.cjs), seen from an app it starts.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { promisify } from 'node:util';

const GUARD = fileURLToPath(new URL('../install/pm2-no-channel.cjs', import.meta.url));

/** A parent that starts a child as pm2 does and says which messages came and how the child fared. */
const PARENT = `
const { spawn } = require('node:child_process');
const app = \`
process.send('ready'); process.send(null); process.send({ data: { name: 'other' } });
require('node:fs').writeSync(process.channel.fd ?? 3, 'no json at all\\\\n');
console.log('sent', process.connected, process.env.GREETING);
setTimeout(() => console.log('still here'), 200);
\`;
const child = spawn(process.execPath, ['-e', app], {
	env: { GREETING: 'hello' }, stdio: ['pipe', 'pipe', 'pipe', 'ipc']
});
let out = '', got = 0;
child.on('message', () => got++);
child.stdout.on('data', (d) => (out += d));
child.stderr.on('data', (d) => (out += d));
child.on('close', (code) => console.log(JSON.stringify({ got, code, out, connected: child.connected === true })));
`;
const run = async (args) =>
	JSON.parse((await promisify(execFile)(process.execPath, [...args, '-e', PARENT])).stdout);

// regression: one `process.send(null)` of any hosted app ended pm2, and every app with it; another
// message renamed the app there, and the panel could stop or replace it no more
test('what an app sends over its channel never reaches the daemon', async () => {
	const r = await run(['--require', GUARD]);
	assert.equal(r.got, 0);
	assert.equal(r.connected, false);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /sent true hello\n[^]*still here/);
	const unit = readFileSync(new URL('../install/pm2-root.service', import.meta.url), 'utf8');
	assert.match(
		unit,
		/^Environment="PM2_NODE_OPTIONS=--require \/opt\/atc-server\/current\/install\/pm2-no-channel\.cjs"$/m
	);
});

// regression: what an app took in its first seconds was counted for pm2 and never for the app
test('an app starts in the group of its account, where there is one', async () => {
	const group = mkdtempSync(join(tmpdir(), 'atc-group-'));
	const uid = process.getuid();
	if (uid === 0) return; // an account is what it is about
	const parent = `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', ''], { uid: ${uid}, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
child.on('close', (code) => console.log(JSON.stringify({ pid: child.pid, code })));
`;
	const start = async () =>
		JSON.parse(
			(
				await promisify(execFile)(process.execPath, ['--require', GUARD, '-e', parent], {
					env: { ...process.env, ATC_APPS_GROUP: group }
				})
			).stdout
		);
	assert.equal((await start()).code, 0);
	mkdirSync(join(group, `app-${uid}`));
	const procs = join(group, `app-${uid}`, 'cgroup.procs');
	writeFileSync(procs, '');
	const { pid, code } = await start();
	assert.equal(code, 0);
	assert.equal(readFileSync(procs, 'utf8'), String(pid));
});

// regression: an app that put a pipe in the place of its package.json and ended stopped pm2 for good:
// the daemon read it, as root, and waited for somebody to write into it
test('the version of an app is read from a plain file only', async () => {
	const at = mkdtempSync(join(tmpdir(), 'atc-version-'));
	mkdirSync(join(at, 'app/src'), { recursive: true });
	writeFileSync(join(at, 'package.json'), '{"version":"1.2.3"}');
	const ask = async () =>
		(
			await promisify(execFile)(
				process.execPath,
				[
					'--require',
					GUARD,
					'-e',
					`console.log(require('pm2/lib/Utility.js').findPackageVersion(${JSON.stringify(join(at, 'app/src/index.js'))}))`
				],
				{ cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 20_000 }
			)
		).stdout.trim();
	assert.equal(await ask(), '1.2.3');
	await promisify(execFile)('mkfifo', [join(at, 'app/package.json')]);
	assert.equal(await ask(), '1.2.3');
	// both places of pm2 that read it ask through this one name
	const god = readFileSync(new URL('../node_modules/pm2/lib/God.js', import.meta.url), 'utf8');
	assert.equal(god.match(/Utility\.findPackageVersion\(/g)?.length, 2);
	assert.doesNotMatch(god, /find-package-json/);
});
