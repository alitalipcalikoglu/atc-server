// An update cut off by a power loss (install/update-txn.sh): the switch is recorded on disk before it
// happens, and the boot-time recovery goes back to the release that ran or finishes a switch whose
// release had answered. Run on a temp root with systemctl replaced; no real service is touched.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TXN = join(root, 'install/update-txn.sh');

/** A server on <root>: release 1.0.0 running, 1.1.0 built beside it, its configuration and database. */
function server() {
	const r = tempDir('atc-txn-');
	const app = join(r, 'opt/atc-server');
	for (const v of ['1.0.0-a', '1.1.0-b']) {
		mkdirSync(join(app, 'releases', v, 'install'), { recursive: true });
		writeFileSync(join(app, 'releases', v, 'package.json'), JSON.stringify({ version: v }));
		for (const u of ['atc-agent', 'atc-panel', 'pm2-root'])
			writeFileSync(join(app, 'releases', v, 'install', `${u}.service`), `${u} of ${v}\n`);
	}
	symlinkSync(join(app, 'releases/1.0.0-a'), join(app, 'current'));
	mkdirSync(join(r, 'etc/atc-server'), { recursive: true });
	writeFileSync(
		join(r, 'etc/atc-server/panel.env'),
		'PORT=3900\nDATABASE_URL=/var/lib/atc-server/panel.db\n'
	);
	mkdirSync(join(r, 'etc/systemd/system/caddy.service.d'), { recursive: true });
	for (const u of ['atc-agent', 'atc-panel', 'pm2-root'])
		writeFileSync(join(r, 'etc/systemd/system', `${u}.service`), `${u} of 1.0.0-a\n`);
	writeFileSync(join(r, 'etc/systemd/system/caddy.service.d/atc.conf'), 'caddy of 1.0.0\n');
	mkdirSync(join(r, 'var/lib/atc-server'), { recursive: true });
	writeFileSync(join(r, 'var/lib/atc-server/panel.db'), 'database before');
	mkdirSync(join(r, 'var/backups/atc-server'), { recursive: true });
	writeFileSync(join(r, 'var/backups/atc-server/pre-update-x.db'), 'database before');
	mkdirSync(join(r, 'run/lock'), { recursive: true });
	return { r, app };
}

/** Runs bash with update-txn.sh's functions on the temp root; systemctl calls go to <root>/systemctl.log. */
function sh(r, body) {
	return spawnSync('bash', ['-c', `ATC_TXN_LIB=1 . "$0"; ${body}`, TXN], {
		encoding: 'utf8',
		env: { ...process.env, ATC_ROOT: r, ATC_SYSTEMCTL: join(r, 'systemctl') }
	});
}
function fakeSystemctl(r) {
	writeFileSync(join(r, 'systemctl'), `#!/bin/sh\necho "$@" >> "${join(r, 'systemctl.log')}"\n`);
	chmodSync(join(r, 'systemctl'), 0o755);
}
/** The boot: the recovery as atc-update-recover.service runs it. */
const boot = (r) =>
	spawnSync('bash', [TXN], {
		encoding: 'utf8',
		env: { ...process.env, ATC_ROOT: r, ATC_SYSTEMCTL: join(r, 'systemctl') }
	});

/** What install.sh does after the record: switch, new units, new configuration, migrated database. */
function switchHalfway(r, app) {
	const res = sh(r, `txn_point_current "${app}/releases/1.1.0-b"`);
	assert.equal(res.status, 0, res.stderr);
	for (const u of ['atc-agent', 'atc-panel', 'pm2-root'])
		writeFileSync(join(r, 'etc/systemd/system', `${u}.service`), `${u} of 1.1.0-b\n`);
	writeFileSync(join(r, 'etc/systemd/system/caddy.service.d/atc.conf'), 'caddy of 1.1.0\n');
	writeFileSync(
		join(r, 'etc/atc-server/panel.env'),
		'PORT=3900\nDATABASE_URL=/var/lib/atc-server/panel.db\nNEW_KEY=1\n'
	);
	writeFileSync(join(r, 'var/lib/atc-server/panel.db'), 'database migrated by 1.1.0');
	writeFileSync(join(r, 'var/lib/atc-server/panel.db-wal'), 'wal');
}

const begin = (r, app, schema = 1) =>
	sh(
		r,
		`txn_begin "${app}/releases/1.0.0-a" "${app}/releases/1.1.0-b" 1.1.0 "${r}/var/backups/atc-server/pre-update-x.db" ${schema}`
	);

test('a power cut after the switch goes back to the release that ran at the next boot', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		const state = readFileSync(join(r, 'var/lib/atc-server/.update/state'), 'utf8');
		assert.match(state, /^phase=switching$/m);
		assert.match(state, new RegExp(`^previous=${app}/releases/1\\.0\\.0-a$`, 'm'));
		switchHalfway(r, app);
		// ... and the power goes: no trap, no rollback. A half-made release is left too.
		mkdirSync(join(app, 'releases/.staging.abc'));
		const res = boot(r);
		assert.equal(res.status, 0, res.stderr);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
		for (const u of ['atc-agent', 'atc-panel', 'pm2-root'])
			assert.equal(
				readFileSync(join(r, 'etc/systemd/system', `${u}.service`), 'utf8'),
				`${u} of 1.0.0-a\n`
			);
		assert.equal(
			readFileSync(join(r, 'etc/systemd/system/caddy.service.d/atc.conf'), 'utf8'),
			'caddy of 1.0.0\n'
		);
		assert.doesNotMatch(readFileSync(join(r, 'etc/atc-server/panel.env'), 'utf8'), /NEW_KEY/);
		// the schema changed: the snapshot is back, the migrated database kept aside
		assert.equal(readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'), 'database before');
		assert.ok(!existsSync(join(r, 'var/lib/atc-server/panel.db-wal')));
		assert.match(res.stderr, /database restored/);
		assert.match(readFileSync(join(r, 'systemctl.log'), 'utf8'), /daemon-reload/);
		assert.ok(!existsSync(join(r, 'var/lib/atc-server/.update')));
		assert.ok(!existsSync(join(app, 'releases/.staging.abc')));
		// the next boot has nothing to do
		assert.equal(boot(r).status, 0);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

// regression: the agent starts the recovery when an updater died, on a server that runs: the panel
// went on writing to the database that was moved away, and lost all of it at its next start
test('on a server that runs, the panel is stopped before its database moves and started after', () => {
	for (const [state, calls] of [
		['active', ['stop atc-panel', 'daemon-reload', '--no-block restart atc-agent atc-panel']],
		['failed', ['stop atc-panel', 'daemon-reload', '--no-block restart atc-agent atc-panel']],
		// at a boot nothing runs yet, and systemd starts the services after this unit
		['inactive', ['daemon-reload']]
	]) {
		const { r, app } = server();
		const db = join(r, 'var/lib/atc-server/panel.db');
		writeFileSync(
			join(r, 'systemctl'),
			`#!/bin/sh
case "$1" in is-active) echo ${state}; exit 0 ;; esac
echo "$@ [$(cat "${db}")]" >> "${join(r, 'systemctl.log')}"\n`
		);
		chmodSync(join(r, 'systemctl'), 0o755);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		const res = boot(r);
		assert.equal(res.status, 0, res.stderr);
		const log = readFileSync(join(r, 'systemctl.log'), 'utf8').trim().split('\n');
		// Caddy runs with the settings of the other release: started again with those of before
		const wanted = state === 'inactive' ? calls : [...calls, '--no-block restart caddy'];
		assert.deepEqual(
			log.map((l) => l.replace(/ \[.*/, '')),
			wanted,
			state
		);
		if (state === 'inactive') continue;
		assert.match(log[0], /migrated by 1\.1\.0/);
		assert.match(log[2], /database before/);
	}
});

test('without a schema change the database is left as it is', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app, 0).status, 0);
		switchHalfway(r, app);
		assert.equal(boot(r).status, 0);
		assert.equal(
			readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'),
			'database migrated by 1.1.0'
		);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

test('a cut after the new release answered finishes the update and keeps it', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		assert.equal(sh(r, 'txn_phase healthy').status, 0);
		assert.match(
			readFileSync(join(r, 'var/lib/atc-server/.update/state'), 'utf8'),
			/^phase=healthy$/m
		);
		const res = boot(r);
		assert.equal(res.status, 0, res.stderr);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.1.0-b'));
		assert.match(readFileSync(join(r, 'etc/atc-server/panel.env'), 'utf8'), /NEW_KEY/);
		assert.equal(
			readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'),
			'database migrated by 1.1.0'
		);
		assert.ok(!existsSync(join(r, 'var/lib/atc-server/.update')));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

test('a cut in the middle of a rollback finishes the rollback', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		assert.equal(sh(r, 'txn_phase rolling_back').status, 0);
		assert.equal(boot(r).status, 0);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
		assert.equal(readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'), 'database before');
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

// regression: an installer killed without a reboot left its record; a reboot long after would have put
// the database from before that update back
test('a record the server ran on past, or of releases no longer in use, is dropped', () => {
	for (const stale of ['ran on', 'other release']) {
		const { r, app } = server();
		try {
			fakeSystemctl(r);
			assert.equal(begin(r, app).status, 0);
			switchHalfway(r, app);
			let current = join(app, 'releases/1.1.0-b');
			if (stale === 'ran on') {
				const old = Date.now() / 1000 - 3 * 3600;
				utimesSync(join(r, 'var/lib/atc-server/.update/state'), old, old);
			} else {
				current = join(app, 'releases/1.2.0-c');
				mkdirSync(current);
				assert.equal(sh(r, `txn_point_current "${current}"`).status, 0);
			}
			const res = boot(r);
			assert.equal(res.status, 0, res.stderr);
			assert.match(res.stderr, /out of date/);
			assert.equal(readlinkSync(join(app, 'current')), current);
			assert.equal(
				readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'),
				'database migrated by 1.1.0'
			);
			assert.ok(!existsSync(join(r, 'var/lib/atc-server/.update')));
		} finally {
			rmSync(r, { recursive: true, force: true });
		}
	}
});

test('a cut before the switch keeps the database; one inside the restore is picked up again', () => {
	const { r, app } = server();
	const db = join(r, 'var/lib/atc-server/panel.db');
	try {
		fakeSystemctl(r);
		// written by the old release after the snapshot: not lost
		assert.equal(begin(r, app).status, 0);
		writeFileSync(db, 'database a moment later');
		assert.equal(boot(r).status, 0);
		assert.equal(readFileSync(db, 'utf8'), 'database a moment later');
		// the database was moved away and the power went, and current is missing too
		assert.equal(begin(r, app).status, 0);
		assert.equal(sh(r, 'txn_phase rolling_back').status, 0);
		unlinkSync(db);
		unlinkSync(join(app, 'current'));
		const res = boot(r);
		assert.equal(res.status, 0, res.stderr);
		assert.equal(readFileSync(db, 'utf8'), 'database before');
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

// the panel's user owns the data folder: a record it wrote would choose what root restores
test('a record that is not root-only or names no release folder is refused', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		const dir = join(r, 'var/lib/atc-server/.update');
		chmodSync(dir, 0o770);
		let res = boot(r);
		assert.notEqual(res.status, 0);
		assert.match(res.stderr, /not root's alone/);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.1.0-b'));
		chmodSync(dir, 0o700);
		const state = join(dir, 'state');
		for (const bad of ['/etc', `${app}/releases/.staging.x`, `${app}/releases/../../../etc`]) {
			writeFileSync(
				state,
				readFileSync(state, 'utf8').replace(/^previous=.*$/m, `previous=${bad}`),
				{ mode: 0o600 }
			);
			res = boot(r);
			assert.notEqual(res.status, 0, bad);
			assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.1.0-b'));
		}
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

// regression: on a full disk settings_lost leaves a link to the copies it kept. One that led into the
// panel's own folder let the panel choose what root puts in /etc at the next boot
test('kept settings are followed out of the data folder of the panel, never into it', () => {
	for (const [name, where, mode, ok] of [
		['beside it', 'var/lib/atc-server-settings-kept-x', 0o755, true],
		['in it', 'var/lib/atc-server/settings-kept-x', 0o770, false],
		['gone', null, 0o755, true]
	]) {
		const { r, app } = server();
		try {
			fakeSystemctl(r);
			chmodSync(join(r, 'var/lib'), 0o755);
			chmodSync(join(r, 'var/lib/atc-server'), mode);
			assert.equal(begin(r, app).status, 0);
			switchHalfway(r, app);
			const conf = join(r, 'var/lib/atc-server/.update/conf');
			const kept = join(r, where ?? 'nowhere');
			if (where) {
				renameSync(conf, kept);
				chmodSync(kept, 0o700);
			} else rmSync(conf, { recursive: true });
			symlinkSync(kept, conf);
			const res = boot(r);
			assert.equal(res.status === 0, ok, `${name}: ${res.stderr}`);
			const env = readFileSync(join(r, 'etc/atc-server/panel.env'), 'utf8');
			assert.equal(env.includes('NEW_KEY'), !ok || !where, name);
			assert.equal(readlinkSync(join(app, 'current')).endsWith('1.0.0-a'), ok, name);
			if (!where) continue;
			// (the record goes when it is done, what was kept stays)
			assert.ok(existsSync(join(kept, 'panel.env')), name);
		} finally {
			rmSync(r, { recursive: true, force: true });
		}
	}
});

// regression: the way back ended there, before the database
test('a record without the settings still puts the release and the database back', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		rmSync(join(r, 'var/lib/atc-server/.update/conf'), { recursive: true });
		const res = boot(r);
		assert.equal(res.status, 0, res.stderr);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'));
		assert.equal(readFileSync(join(r, 'var/lib/atc-server/panel.db'), 'utf8'), 'database before');
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

test('the recovery does nothing while an installation or update holds the lock', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		assert.equal(begin(r, app).status, 0);
		switchHalfway(r, app);
		const lock = join(r, 'run/lock/atc-server-admin.lock');
		const res = spawnSync('flock', ['-n', lock, 'bash', TXN], {
			encoding: 'utf8',
			env: { ...process.env, ATC_ROOT: r, ATC_SYSTEMCTL: join(r, 'systemctl') }
		});
		assert.equal(res.status, 0);
		assert.match(res.stderr, /is running; nothing done/);
		assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.1.0-b'));
		assert.ok(existsSync(join(r, 'var/lib/atc-server/.update/state')));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});

test('install.sh records the switch before it and the unit runs the recovery before the services', () => {
	const sh = readFileSync(join(root, 'install.sh'), 'utf8');
	const at = (re) => {
		const m = re.exec(sh);
		assert.ok(m, `install.sh lacks ${re}`);
		return m.index;
	};
	const begin = at(/\ttxn_begin "\$PREV" "\$release"/);
	const move = at(
		/\nmv "\$stage" "\$release"\npoint_node "\$NODE_DIR" "\$APP_DIR"\npoint_current "\$release" "\$APP_DIR"\n/
	);
	const healthy = at(/\ntxn_phase healthy \|\| txn_end\n/);
	const end = at(/\nbash "\$release\/install\/prune-releases\.sh"[^\n]*\ntxn_end\n/);
	assert.ok(
		at(/install -m 0755 "\$1\/install\/update-txn\.sh" "\$APP_DIR\/bin\/atc-update-recover"/) <
			begin
	);
	assert.ok(at(/\nload_record "\$stage"\n/) < begin);
	assert.ok(begin < move && move < healthy && healthy < end);
	// no non-atomic switch of current is left
	assert.doesNotMatch(sh, /ln -sfn "\$(release|PREV)" "\$APP_DIR\/current"/);
	assert.doesNotMatch(
		readFileSync(join(root, 'install/update.sh'), 'utf8'),
		/ln -sfn "\$\w+" "\$APP_DIR\/current"/
	);
	const unit = readFileSync(join(root, 'install/atc-update-recover.service'), 'utf8');
	assert.match(
		unit,
		/^Before=atc-agent\.service atc-panel\.service pm2-root\.service caddy\.service$/m
	);
	assert.match(unit, /^ExecStart=\/opt\/atc-server\/bin\/atc-update-recover$/m);
	assert.match(unit, /^Type=oneshot$/m);
	assert.match(unit, /^WantedBy=multi-user\.target$/m);
});

// regression: the shared Node link moved before the build and never went back: the release
// before was started with a Node it had never been tried with
test('going back puts the Node link where the release that ran had it', () => {
	for (const how of ['the release names its Node', 'the record names it']) {
		const { r, app } = server();
		try {
			fakeSystemctl(r);
			for (const v of ['v24', 'v26']) {
				mkdirSync(join(app, 'runtime', `node-${v}`, 'bin'), { recursive: true });
				writeFileSync(join(app, 'runtime', `node-${v}`, 'bin/node'), '#!/bin/sh\n');
				chmodSync(join(app, 'runtime', `node-${v}`, 'bin/node'), 0o755);
			}
			const old = join(app, 'runtime/node-v24');
			symlinkSync(old, join(app, 'runtime/node'));
			if (how === 'the release names its Node')
				writeFileSync(join(app, 'releases/1.0.0-a/.node-dir'), `${old}\n`);
			const res = sh(
				r,
				`txn_begin "${app}/releases/1.0.0-a" "${app}/releases/1.1.0-b" 1.1.0 "" 0 ${how === 'the record names it' ? `"${old}"` : '""'}`
			);
			assert.equal(res.status, 0, res.stderr);
			// the switch: the link and the release move, then the power goes
			unlinkSync(join(app, 'runtime/node'));
			symlinkSync(join(app, 'runtime/node-v26'), join(app, 'runtime/node'));
			switchHalfway(r, app);
			assert.equal(boot(r).status, 0);
			assert.equal(readlinkSync(join(app, 'current')), join(app, 'releases/1.0.0-a'), how);
			assert.equal(readlinkSync(join(app, 'runtime/node')), old, how);
		} finally {
			rmSync(r, { recursive: true, force: true });
		}
	}
});

test('a Node the record names outside the installation is never linked', () => {
	const { r, app } = server();
	try {
		fakeSystemctl(r);
		mkdirSync(join(app, 'runtime/node-v26/bin'), { recursive: true });
		symlinkSync(join(app, 'runtime/node-v26'), join(app, 'runtime/node'));
		mkdirSync(join(r, 'elsewhere/bin'), { recursive: true });
		writeFileSync(join(r, 'elsewhere/bin/node'), '#!/bin/sh\n');
		chmodSync(join(r, 'elsewhere/bin/node'), 0o755);
		assert.equal(
			sh(
				r,
				`txn_begin "${app}/releases/1.0.0-a" "${app}/releases/1.1.0-b" 1.1.0 "" 0 "${r}/elsewhere"`
			).status,
			0
		);
		switchHalfway(r, app);
		assert.equal(boot(r).status, 0);
		assert.equal(readlinkSync(join(app, 'runtime/node')), join(app, 'runtime/node-v26'));
	} finally {
		rmSync(r, { recursive: true, force: true });
	}
});
