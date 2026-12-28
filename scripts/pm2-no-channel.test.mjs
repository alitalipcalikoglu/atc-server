// What the daemon of pm2 loads first (install/pm2-no-channel.cjs), seen from an app it starts.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
