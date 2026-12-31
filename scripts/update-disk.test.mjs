// The disks of a self-update (install/update.sh): it is started by the agent and runs on alone, so
// it asks for room and watches the disks itself, until the switch to the new release begins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = readFileSync(join(root, 'install/update.sh'), 'utf8');
const GB = 1024 ** 3;

/**
 * Runs `body` with update.sh's functions and a `stat` that answers for the disks: 40 GB each, the
 * free bytes from the file `$1/free` (a disk named *dead* does not answer), `$ENTRIES` (all and free file entries).
 */
const sh = (dir, free, body) =>
	execFileSync(
		'bash',
		[
			'-c',
			`ATC_UPDATE_LIB=1 . "$0"
			timeout() { shift 3; if [ "$1" = stat ]; then case "$6" in *dead*) return 137 ;; esac
				echo "$(cat "$D/free") ${40 * GB} 1 \${ENTRIES:-}"; fi; }
			D="$1"; echo ${free} > "$D/free"
			${body}`,
			join(root, 'install/update.sh'),
			dir
		],
		{ encoding: 'utf8' }
	).trim();
const inDir = (fn) => () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-upd-disk-'));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

test(
	'refuses below the reserve and what is needed above it, with the numbers of disk-room.ts',
	inDir((dir) => {
		const short = (free, kind, more, path = '/opt') =>
			sh(dir, free, `disk_short ${kind} ${more} ${path} || echo room`);
		assert.equal(short(2 * GB, 'reserve', 0), 'room');
		assert.equal(short(2 * GB - 1, 'reserve', 0), '/opt 2147 2147');
		assert.equal(short(2 * GB, 'reserve', GB, '/opt/not/there'), '/opt/not/there 2147 3221');
		assert.equal(short(GB, 'floor', 0), 'room');
		assert.equal(short(GB - 1, 'floor', 0), '/opt 1073 1073');
		mkdirDead(dir);
		assert.equal(short(0, 'reserve', 0, `${dir}/dead`), 'room');
	})
);

// regression: only bytes were counted, and a release is tens of thousands of small files
test(
	'counts the file entries of a disk as well as its bytes',
	inDir((dir) => {
		const short = (entries, kind = 'reserve') =>
			sh(dir, 30 * GB, `ENTRIES="${entries}"; disk_short ${kind} 0 /opt || echo room`);
		assert.match(short('2621440 26214'), /^\/opt 429 2147 inodes$/);
		assert.match(short('2621440 26214', 'floor'), / inodes$/);
		assert.equal(short('2621440 2000000'), 'room');
		// a file system that counts none, and one that says nothing
		assert.equal(short('0 0'), 'room');
		assert.equal(short(''), 'room');
		// large numbers do not run over
		assert.equal(short('4000000000 3900000000'), 'room');
	})
);
const mkdirDead = (dir) => execFileSync('mkdir', ['-p', join(dir, 'dead')]);

test(
	'ends the installer and all it started when the disk gets to its floor',
	inDir((dir) => {
		const out = sh(
			dir,
			5 * GB,
			`(sleep 1; echo ${GB / 2} > "$D/free") &
			disk_watched "$D/record" /opt bash -c 'trap "echo ended; exit 1" TERM; (sleep 4; touch '"$D"'/child) & wait'
			echo "code $? [$DISK_FULL]"; sleep 4`
		);
		assert.match(out, /^ended\ncode 1 \[\/opt 536 1073\]$/);
		assert.ok(!existsSync(join(dir, 'child')));
	})
);

// regression: the disks were asked five times a second for as long as a build runs
test(
	'asks the disks about once a second',
	inDir((dir) => {
		const out = sh(
			dir,
			5 * GB,
			`disk_short() { echo look >> "$D/looks"; return 1; }
			disk_watched "$D/record" /opt sleep 2; wc -l < "$D/looks"`
		);
		assert.ok(Number(out) >= 2 && Number(out) <= 3, out);
	})
);

test(
	'leaves it to end once the switch is recorded, whatever the disk says; an old record is none',
	inDir((dir) => {
		const run = (record) =>
			sh(
				dir,
				5 * GB,
				`touch -d '2 hours ago' "$D/record"
				disk_watched "$D/record" /opt bash -c '${record}; echo 1 > '"$D"'/free; sleep 2; echo switched; exit 3'
				echo "code $? [$DISK_FULL]"`
			);
		assert.equal(run('touch "$0"/record'.replace('"$0"', dir)), 'switched\ncode 3 []');
		assert.equal(run('true'), 'code 1 [/opt 0 1073]');
	})
);

// regression: these steps are functions of the script, and nothing watched them
test(
	'ends a step before the installer too, with what it started, and says how it ended otherwise',
	inDir((dir) => {
		const out = sh(
			dir,
			5 * GB,
			`slow() { sleep 30 | cat; echo not reached; }
			(sleep 1; echo ${GB / 2} > "$D/free") &
			disk_watched "" /opt slow; echo "code $? [$DISK_FULL]"
			quick() { echo "did $1"; return 4; }
			echo ${5 * GB} > "$D/free"
			disk_watched "" /opt quick it; echo "code $? [$DISK_FULL]"
			mkdir "$D/in" "$D/out"; echo hi > "$D/in/f"; tar -czf "$D/a.tgz" -C "$D" in
			disk_watched "" /opt unpack "$D/a.tgz" "$D/out" && cat "$D/out/f"`
		);
		assert.equal(out, 'code 1 [/opt 536 1073]\ndid it\ncode 4 []\nhi');
	})
);

test('going back to a release is not refused, everything else asks before it writes', () => {
	const at = (text) => {
		const i = script.indexOf(text);
		assert.ok(i > 0, `update.sh lacks ${text}`);
		return i;
	};
	assert.ok(at('if [ -n "$SWITCH" ]; then') < at('\nroom_for_release\n'));
	assert.ok(at('\nroom_for_release\n') < at('PHASE=backup;'));
	// regression: the download, unpacking it and the copies of the database were not watched
	for (const step of [
		'back_up "$PREV"',
		'db_snapshot "$PREV"',
		'fetch_to "$1" "$tar"',
		'unpack "$tar"'
	])
		assert.match(
			script,
			new RegExp(`\\n\\t+watched "\\$\\(say "[^"]+" "[^"]+"\\)" ${step.replace(/[$]/g, '\\$')}`)
		);
	at('disk_watched "$(dirname "$DB")/.update/state" "$DISKS" bash "$FROM/install.sh"');
	// one number in two languages
	const bytes = Number(/^RELEASE_BYTES=(\d+)$/m.exec(script)[1]);
	const guard = readFileSync(join(root, 'agent/src/disk-guard.ts'), 'utf8');
	assert.equal(bytes, 900 * 1024 ** 2);
	assert.match(guard, /RELEASE_BYTES = 900 \* 1024 \*\* 2;/);
});

// `systemctl stop` ended the runner alone: the installer and its build went on for minutes, with
// the lock of installations held by nobody
test(
	'ends what it watches when the update is stopped, and not once the switch is recorded',
	inDir((dir) => {
		const run = (before) =>
			sh(
				dir,
				5 * GB,
				`touch -d '2 hours ago' "$D/record"
				(sleep 1; kill -TERM $$) &
				disk_watched "$D/record" /opt bash -c '${before}; sleep 3; echo went on; exit 3'
				echo "code $? [$DISK_FULL] [$STOPPED]"`
			);
		assert.equal(run('true'), 'code 1 [] [1]');
		assert.equal(run(`touch ${dir}/record`), 'went on\ncode 3 [] []');
	})
);

test('a stopped installer takes its build along, which has a process group of its own', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-build-stop-'));
	try {
		const installer = readFileSync(join(root, 'install.sh'), 'utf8');
		const fn = (name) => {
			const from = installer.indexOf(`\n${name}() {`);
			return installer.slice(from, installer.indexOf('\n}\n', from) + 3);
		};
		const npm = `npm() { echo began >> "${dir}/log"; sleep 4; echo ended >> "${dir}/log"; }; export -f npm`;
		const child = spawn('bash', [
			'-c',
			`set -euo pipefail
			CHANGING="${dir}/changing.pid"; SCRATCH=(); BUILD_SWAP=""; BUILD_CAP_MB=""; BUILD_SECONDS=60; BUILD_HEAP_MB=64
			stage="${dir}"; BUILD_GROUP="${dir}/group"
			${npm}
			systemd-run() { return 1; }; choom() { shift 3; "$@"; }
			${['changes_open', 'cleanup', 'build_off', 'swap_off', 'build_release'].map(fn).join('\n')}
			trap cleanup EXIT
			(build_release)`
		]);
		const over = new Promise((done) => child.on('exit', done));
		while (!existsSync(join(dir, 'log')) && child.exitCode === null)
			await new Promise((r) => setTimeout(r, 50));
		assert.equal(child.exitCode, null, 'the build ended before it began');
		child.kill('SIGTERM');
		await over;
		await new Promise((r) => setTimeout(r, 4500));
		assert.equal(readFileSync(join(dir, 'log'), 'utf8'), 'began\n');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
