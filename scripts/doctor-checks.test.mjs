// audit 2026-12-23: doctor said "healthy" with Caddy down, the disk full or the recovery failed
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deepProblems, failedUnits, pinnedNode, spaceProblem } from './lib/doctor-checks.mjs';

const GB = 1024 ** 3;
const fs = (freeBytes, totalBytes, ffree = 900_000, files = 1_000_000) => ({
	bsize: 4096,
	bavail: Math.floor(freeBytes / 4096),
	blocks: Math.floor(totalBytes / 4096),
	ffree,
	files
});

test('the Node version is the one the installer pins', () => {
	const installSh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
	assert.match(pinnedNode(installSh), /^v\d+\.\d+\.\d+$/);
	assert.equal(pinnedNode('NODE_VERSION="${ATC_NODE_VERSION:-v26.15.1}"\n'), 'v26.15.1');
	assert.equal(pinnedNode('echo nothing'), null);
});

test('a file system is too full by bytes, by share or by file entries', () => {
	assert.equal(spaceProblem(fs(40 * GB, 100 * GB)), null);
	// a small disk with little room in bytes
	assert.match(spaceProblem(fs(0.5 * GB, 10 * GB)), /512 MB boş/);
	// a large disk: gigabytes free, but a share that no longer takes a backup
	assert.match(spaceProblem(fs(20 * GB, 1000 * GB)), /%2\.0 boş/);
	// room in bytes, none in entries
	assert.match(spaceProblem(fs(40 * GB, 100 * GB, 10_000, 1_000_000)), /inode/);
	// a file system that counts no entries (btrfs) is judged by its bytes alone
	assert.equal(spaceProblem(fs(40 * GB, 100 * GB, 0, 0)), null);
});

test('the failed units are read from the list of systemd', () => {
	assert.deepEqual(
		failedUnits(
			'atc-update-recover.service loaded failed failed Recover a panel update\n' +
				'  atc-watchdog.timer loaded failed failed Watchdog\n' +
				// a remote disk that cannot connect and a task that failed are not the installation's
				'atc-disk-offsite.service loaded failed failed ATC remote disk offsite\n' +
				'atc-task-report.service loaded failed failed Report\n\n'
		),
		['atc-update-recover.service', 'atc-watchdog.timer']
	);
	assert.deepEqual(failedUnits(''), []);
});

test('the deep health check is told in words', () => {
	assert.deepEqual(deepProblems({ ok: true, db: 'ok', failed: [] }), []);
	assert.deepEqual(deepProblems({ ok: false, db: 'ok', failed: ['caddy', 'version'] }), [
		'Caddy çalışmıyor',
		'ajan başka bir sürümde çalışıyor'
	]);
	assert.deepEqual(deepProblems({ ok: false, db: 'error' }), ['veritabanı yanıt vermiyor']);
	assert.deepEqual(deepProblems(null), ['yanıt okunamadı']);
});

test('doctor uses these checks', () => {
	const doctor = readFileSync(new URL('./doctor.mjs', import.meta.url), 'utf8');
	for (const name of ['deepProblems', 'failedUnits', 'pinnedNode', 'spaceProblem'])
		assert.ok(doctor.includes(`${name}(`), name);
	assert.match(doctor, /api\/health\?deep=1/);
});
