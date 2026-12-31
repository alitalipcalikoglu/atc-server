import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const unit = (name) => readFileSync(new URL(`../install/${name}`, import.meta.url), 'utf8');
const mb = (text, key) => {
	const m = new RegExp(`^${key}=(\\d+)([MG])$`, 'm').exec(text);
	return m ? Number(m[1]) * (m[2] === 'G' ? 1024 : 1) : null;
};

// review (whole-project analysis): only V8's heap was capped; what is outside it had no ceiling
test('the panel has a memory ceiling above its budget and below a small server', () => {
	const panel = unit('atc-panel.service');
	const budget = JSON.parse(
		readFileSync(new URL('./resource-budget.json', import.meta.url), 'utf8')
	);
	const high = mb(panel, 'MemoryHigh');
	const max = mb(panel, 'MemoryMax');
	assert.ok(high && max, 'MemoryHigh and MemoryMax are set');
	assert.ok(high > budget.panel.memoryMb * 2, 'room over the idle budget');
	assert.ok(max > high && max <= 1024);
});

// regression: the fixed pair above is more than a server of 1 GB has; the agent writes the
// pair that fits (agent/src/memory-ceilings.test.ts holds the numbers), and it goes with the product
test('the ceiling written for this server is named in the unit and removed with the product', () => {
	const source = readFileSync(new URL('../agent/src/memory-ceilings.ts', import.meta.url), 'utf8');
	const name = /PANEL_DROP_IN = '(atc-panel\.service\.d)\/([\w.-]+)'/.exec(source);
	assert.ok(name, 'the drop-in has a name');
	assert.ok(unit('atc-panel.service').includes(`${name[1]}/${name[2]}`));
	assert.ok(unit('uninstall.sh').includes(`/${name[1]}"`));
	const main = readFileSync(new URL('../agent/src/main.ts', import.meta.url), 'utf8');
	assert.match(main, /writePanelCeiling\(\)/);
	assert.match(main, /watchOwnMemory\(/);
});

// regression: Caddy, the way in to every site and to the panel, was started once and had no
// ceiling: after a crash it stayed down, and what it took under a flood it took from everything else
test('Caddy comes back after a crash and has a ceiling on its memory', () => {
	const caddy = unit('caddy-override.conf');
	assert.match(caddy, /^Restart=on-failure$/m);
	assert.match(caddy, /^RestartSec=\d+$/m);
	const share = /^MemoryMax=(\d+)%$/m.exec(caddy);
	assert.ok(share, 'a share of the memory of the server, whatever its size');
	assert.ok(Number(share[1]) >= 25 && Number(share[1]) <= 60);
	// its own collector follows the ceiling of the unit; a second, softer one would only slow it
	assert.doesNotMatch(caddy, /^MemoryHigh=/m);
});

// regression: the kernel killed one hosted app for its memory and systemd stopped the whole
// unit with it, every other app included (the default, OOMPolicy=stop)
test('one process killed for its memory does not take its whole unit along', () => {
	for (const name of ['pm2-root.service', 'atc-agent.service'])
		assert.match(unit(name), /^OOMPolicy=continue$/m, name);
	// the panel is one process: killed, it is started again as a whole
	assert.doesNotMatch(unit('atc-panel.service'), /^OOMPolicy=/m);
});

// regression: every hosted app inherited LimitCORE=infinity from pm2's unit
test('hosted apps write no core dumps unless the admin asks for them', () => {
	assert.match(unit('pm2-root.service'), /^LimitCORE=0$/m);
	assert.doesNotMatch(unit('pm2-root.service'), /^LimitCORE=infinity$/m);
});

// regression: after a reboot every app started before Docker and the databases were up
test('hosted apps start after Docker and the database services', () => {
	const after = /^After=(.*)$/m.exec(unit('pm2-root.service'))[1].split(' ');
	for (const name of ['network.target', 'docker.service', 'postgresql.service', 'mariadb.service'])
		assert.ok(after.includes(name), name);
});

// what comes back by itself after a crash: the panel, the agent, pm2 and Caddy
test('every unit of the product is started again after a failure', () => {
	assert.match(unit('atc-panel.service'), /^Restart=always$/m);
	assert.match(unit('atc-agent.service'), /^Restart=always$/m);
	assert.match(unit('pm2-root.service'), /^Restart=on-failure$/m);
	assert.match(unit('caddy-override.conf'), /^Restart=on-failure$/m);
});

// review (whole-project analysis): the security scan ran every five minutes past its cache
test('the security findings are refreshed on their own half-hourly turn', () => {
	const rules = readFileSync(
		new URL('../src/lib/server/panel/schedules.ts', import.meta.url),
		'utf8'
	);
	assert.match(rules, /schedule\('rules\.security', '7,37 \* \* \* \*'/);
	const fiveMinutes = rules.slice(
		rules.indexOf("schedule('rules.disks-services'"),
		rules.indexOf("schedule('rules.security'")
	);
	assert.ok(!fiveMinutes.includes('refreshFindings'), 'not in the five-minute run');
});

// every toast goes through src/lib/toast.ts, which decides how long an error stays
test("nothing shows a toast past the panel's own toast module", () => {
	const hits = execFileSync(
		'grep',
		['-rlE', "import \\{[^}]*\\btoast\\b[^}]*\\} from 'svelte-sonner'", 'src'],
		{ cwd: new URL('..', import.meta.url), encoding: 'utf8' }
	)
		.split('\n')
		.filter(Boolean);
	assert.deepEqual(hits, ['src/lib/toast.ts']);
});

// regression: the pm2 daemon ran on servers that host no app under it too
test('pm2 does not start while the agent has put it to rest, and starts without that file', () => {
	assert.match(unit('pm2-root.service'), /^ConditionPathExists=!\/opt\/atc-server\/pm2-idle$/m);
	const agent = readFileSync(new URL('../agent/src/pm2-client.ts', import.meta.url), 'utf8');
	assert.match(agent, /PM2_REST_MARK = '\/opt\/atc-server\/pm2-idle'/);
});

// regression: the panel's unit left open what a Node server never needs
test('the panel holds no privilege and opens no device', () => {
	const panel = unit('atc-panel.service');
	assert.match(panel, /^CapabilityBoundingSet=$/m);
	for (const key of [
		'PrivateDevices',
		'ProtectKernelTunables',
		'ProtectKernelModules',
		'ProtectControlGroups',
		'RestrictNamespaces',
		'RestrictSUIDSGID'
	])
		assert.match(panel, new RegExp(`^${key}=yes$`, 'm'), key);
	// V8 writes the code it runs
	assert.doesNotMatch(panel, /^MemoryDenyWriteExecute/m);
});

// regression: two lines a minute of a timer that had nothing to say filled the journal
test('the watchdog is heard in the journal only when it did something', () => {
	const own = unit('atc-watchdog.service');
	assert.match(own, /^LogLevelMax=notice$/m);
	assert.match(own, /^SyslogLevel=notice$/m);
});
