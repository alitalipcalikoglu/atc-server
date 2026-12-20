// install/uninstall.sh on a made-up system: what goes, what stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../install/uninstall.sh');
const PANEL = ['etc/systemd/system/atc-panel.service', 'etc/systemd/system/atc-agent.service'];
const HOSTING = [
	'etc/systemd/system/pm2-root.service',
	'etc/systemd/system/atc-task-night.service',
	'etc/systemd/system/atc-task-night.timer',
	'etc/systemd/system/atc-disk-nas.service',
	'etc/systemd/system/caddy.service.d/atc.conf'
];
const KEPT = [
	'etc/systemd/system/atc-vpn-dns.service',
	'etc/systemd/system/other.service',
	'etc/atc-server/panel.env',
	'var/lib/atc-server/panel.db',
	'opt/atc-server/current/x',
	'srv/apps/shop/data',
	'var/backups/atc-restic/config'
];
const FILES = [...PANEL, ...HOSTING, ...KEPT];

/** @param {string[]} args */
function run(...args) {
	const root = mkdtempSync(join(tmpdir(), 'atc-uninstall-'));
	for (const f of FILES) {
		mkdirSync(join(root, f, '..'), { recursive: true });
		writeFileSync(join(root, f), '');
	}
	mkdirSync(join(root, 'run/lock'), { recursive: true });
	const bin = join(root, 'bin');
	mkdirSync(bin);
	// nothing is active after it was stopped
	writeFileSync(
		join(bin, 'systemctl'),
		`#!/bin/sh\necho "$*" >> "${root}/calls"\n[ "$1" != is-active ]\n`
	);
	chmodSync(join(bin, 'systemctl'), 0o755);
	// its own session: no terminal to ask on
	const r = spawnSync('setsid', ['-w', 'bash', SCRIPT, ...args], {
		encoding: 'utf8',
		env: { PATH: `${bin}:${process.env.PATH}`, ATC_ROOT: root }
	});
	return {
		status: r.status,
		out: r.stdout + r.stderr,
		gone: FILES.filter((f) => !existsSync(join(root, f))),
		calls: existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''
	};
}

test('without options only the panel and the agent go', () => {
	const r = run('--yes');
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.gone, PANEL);
	assert.doesNotMatch(r.calls, /pm2-root|caddy/);
});

test('--stop-hosting ends what the panel runs and deletes no data', () => {
	const r = run('--stop-hosting', '--yes');
	assert.equal(r.status, 0, r.out);
	assert.deepEqual(r.gone, [...PANEL, ...HOSTING]);
	// tasks first: none starts while the rest goes
	assert.ok(r.calls.indexOf('atc-task-night.timer') < r.calls.indexOf('pm2-root'));
	assert.match(r.calls, /restart caddy/);
});

test('without a terminal to ask on and without --yes nothing changes', () => {
	const r = run('--stop-hosting');
	assert.equal(r.status, 1);
	assert.match(r.out, /--yes/);
	assert.deepEqual(r.gone, []);
	assert.equal(run('--everything', '--yes').status, 1);
});
