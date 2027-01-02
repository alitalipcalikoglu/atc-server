// A first installation has no /etc/atc-server/panel.env until its setup step writes it.
import { tempDir } from './lib/temp-dir.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const install = readFileSync(
	join(dirname(fileURLToPath(import.meta.url)), '../install.sh'),
	'utf8'
);

// a port read before the setup step ended the first installation (sed found no file; pipefail and
// set -e stopped the script without a word)
test('install.sh reads nothing of panel.env before setup that fails without it', () => {
	const before = install.slice(0, install.indexOf('log "Yapılandırma"'));
	// top-level lines only: those in functions run on an existing installation
	const reads = before.split('\n').filter((l) => /^\S.*panel\.env/.test(l));
	assert.ok(reads.length > 0);
	for (const line of reads) {
		const r = spawnSync('bash', ['-c', `set -euo pipefail\nCONF_DIR=/nonexistent/atc\n${line}`]);
		assert.equal(r.status, 0, `fails without panel.env: ${line}`);
	}
});

// the installer of 1.32.0 took the switch record and point_current from the release it installs, and
// stopped on every older one (`--release v1.31.0`)
test('install.sh installs a release that lacks the files newer ones brought', () => {
	const dir = tempDir('atc-install-');
	for (const d of ['app/bin', 'app/releases/old/install', 'data', 'conf'])
		mkdirSync(join(dir, d), { recursive: true });
	writeFileSync(join(dir, 'conf/panel.env'), 'PORT=3900\n');
	writeFileSync(join(dir, 'app/releases/old/install/update.sh'), '');
	const cut = (from, to) => {
		const start = install.indexOf(from);
		assert.ok(start >= 0, from);
		return install.slice(start, install.indexOf(to, start) + to.length);
	};
	const r = spawnSync(
		'bash',
		[
			'-c',
			[
				'set -euo pipefail',
				'APP_DIR="$1/app" DATA_DIR="$1/data" CONF_DIR="$1/conf" stage="$1/app/releases/old"',
				cut('point_current() {', '. "$stage/install/update.sh"'),
				cut('load_record() {', '\n}\n'),
				'load_record "$stage"',
				'txn_begin a b 1 "" 0',
				'test -f "$TXN_DIR/conf/panel.env"',
				'point_current "$stage" "$APP_DIR"',
				'txn_phase healthy',
				'txn_end',
				'readlink "$APP_DIR/current"'
			].join('\n'),
			'install',
			dir
		],
		{ encoding: 'utf8' }
	);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout.trim(), join(dir, 'app/releases/old'));
	assert.ok(!existsSync(join(dir, 'data/.update')));
});

// an install stopped with 403 halfway: each file was one more request to the API, which answers an
// address without a token 60 times an hour
test('install.sh takes the files of a public release from outside the API', () => {
	const code =
		/urls=\$\(printf '%s' "\$meta" \| ATC_WITH_TOKEN=\S+ ATC_ARCH=\S+ ATC_BUILD=\S+ node -e '([^']+)'/.exec(
			install
		);
	assert.ok(code);
	const name = 'atc-server-1.0.0.tar.gz';
	const input = JSON.stringify({
		tag_name: 'v1.0.0',
		assets: [`${name}.sha256`, name].map((n) => ({
			name: n,
			url: `https://api.github.com/${n}`,
			browser_download_url: `https://github.com/${n}`
		}))
	});
	const urls = (token) =>
		spawnSync(process.execPath, ['-e', code[1]], {
			input,
			encoding: 'utf8',
			env: { ...process.env, ATC_WITH_TOKEN: token }
		}).stdout.split('\n');
	const at = (base) => [...['', '.sha256'].map((x) => `${base}/${name}${x}`), 'v1.0.0'];
	assert.deepEqual(urls(''), at('https://github.com'));
	assert.deepEqual(urls('1'), at('https://api.github.com'));
});

// regression: a Git server of one's own with a certificate of the company's authority (trusted by the
// system, so git clones from it) was refused by the panel's API calls: Node read its bundled list only
test('the panel trusts the certificate authorities the system trusts', () => {
	const unit = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../install/atc-panel.service'),
		'utf8'
	);
	assert.match(unit, /^ExecStart=\S+node .*--use-system-ca .*server\/index\.mjs$/m);
	// the trial start before the switch runs the same way
	// regression: the agent asks a backup server over https too, and refused what restic accepts
	const agent = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../install/atc-agent.service'),
		'utf8'
	);
	assert.match(agent, /^ExecStart=\S+node .*--use-system-ca build-agent\/agent\.mjs$/m);
	assert.match(install, /"\$node" --max-old-space-size=256 --use-system-ca server\/index\.mjs/);
});

/** A function of install.sh as text (they end with a brace at the start of a line). */
function fn(name) {
	const from = install.indexOf(`\n${name}() {`);
	assert.ok(from >= 0, `install.sh has no ${name}`);
	return install.slice(from, install.indexOf('\n}\n', from) + 3);
}

// regression: `curl … | bash` runs what it has read so far, and a transfer cut in the middle
// ran the first half of the installer
test('install.sh runs nothing until the whole file is there', () => {
	const lines = install.trimEnd().split('\n');
	assert.equal(lines.at(-1), 'main "$@"');
	assert.equal(lines.at(-2), '}');
	const head = lines.slice(0, lines.indexOf('main() {'));
	assert.ok(head.length > 5);
	// in front of the function: comments and the shell options, nothing that acts
	for (const line of head)
		assert.ok(/^(#.*|set -euo pipefail|)$/.test(line), `runs before the file is whole: ${line}`);
	// every cut of the file is a syntax error that prints nothing and does nothing
	for (const part of [0.1, 0.5, 0.9, 0.999]) {
		const cut = install.slice(0, Math.floor(install.length * part));
		const r = spawnSync('bash', ['-s'], { input: cut, encoding: 'utf8' });
		assert.notEqual(r.status, 0, `a file cut at ${part} ran`);
		assert.equal(r.stdout, '', `a file cut at ${part} printed: ${r.stdout}`);
	}
});

// regression: apt ran at every update, without waiting for the lock, and one repository that
// did not answer ended it
test('apt is asked only for what is missing, waits for the lock and survives a list that fails', () => {
	const dir = tempDir('atc-apt-');
	try {
		const log = join(dir, 'apt.log');
		const bin = (name, body) => {
			writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
			chmodSync(join(dir, name), 0o755);
		};
		// curl and git are there, unzip is not
		bin('dpkg-query', 'case "${@: -1}" in curl|git) printf installed ;; *) exit 1 ;; esac');
		bin(
			'apt-get',
			`echo "$*" >> "${log}"; case " $* " in *" update "*) exit \${UPDATE_RC:-0} ;; esac; exit 0`
		);
		const run = (packages, env = {}) =>
			spawnSync(
				'bash',
				[
					'-c',
					`set -euo pipefail\nlog() { echo "LOG $*"; }\ndie() { echo "DIE $*"; exit 1; }\nAPT_WAIT=(-o DPkg::Lock::Timeout=120)\n${fn('apt_install')}\napt_install ${packages}`
				],
				{ encoding: 'utf8', env: { ...process.env, ...env, PATH: `${dir}:${process.env.PATH}` } }
			);
		assert.equal(run('curl git').status, 0);
		assert.equal(existsSync(log), false, 'apt ran although nothing was missing');
		assert.equal(run('curl unzip git').status, 0);
		assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [
			'-o DPkg::Lock::Timeout=120 update -qq',
			'-o DPkg::Lock::Timeout=120 install -y -qq --no-install-recommends --no-remove unzip'
		]);
		// a repository that does not answer: a warning, and the package is installed all the same
		rmSync(log);
		const warned = run('unzip', { UPDATE_RC: '100' });
		assert.equal(warned.status, 0, warned.stdout);
		assert.match(warned.stdout, /LOG uyarı/);
		assert.match(
			readFileSync(log, 'utf8'),
			/install -y -qq --no-install-recommends --no-remove unzip/
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// regression: `bin/node` alone was taken for a whole Node; a half-unpacked folder stopped
// every later build
test('a Node folder is whole only when node says the version and npm runs', () => {
	const dir = tempDir('atc-node-');
	try {
		const make = (name, { node, npm }) => {
			mkdirSync(join(dir, name, 'bin'), { recursive: true });
			if (node) {
				writeFileSync(join(dir, name, 'bin/node'), `#!/bin/sh\necho ${node}\n`);
				chmodSync(join(dir, name, 'bin/node'), 0o755);
			}
			if (npm) {
				writeFileSync(join(dir, name, 'bin/npm'), '#!/bin/sh\necho 11.0.0\n');
				chmodSync(join(dir, name, 'bin/npm'), 0o755);
			}
			return join(dir, name);
		};
		const whole = (path) =>
			spawnSync('bash', ['-c', `NODE_VERSION=v26.15.0\n${fn('node_whole')}\nnode_whole "$0"`, path])
				.status === 0;
		assert.equal(whole(make('whole', { node: 'v26.15.0', npm: true })), true);
		assert.equal(whole(make('half', { node: 'v26.15.0', npm: false })), false);
		assert.equal(whole(make('other', { node: 'v24.0.0', npm: true })), false);
		assert.equal(whole(make('empty', { node: null, npm: false })), false);
		assert.equal(whole(join(dir, 'missing')), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('install.sh moves the Node link with the release and builds before it moves anything', () => {
	const order = [
		'node_whole "$NODE_DIR"',
		'NODE_BEFORE="$(readlink',
		'disk_short reserve',
		'build_release() {',
		'printf \'%s\\n\' "$NODE_DIR" > "$stage/.node-dir"',
		'trap switch_back EXIT',
		'point_node "$NODE_DIR" "$APP_DIR"\npoint_current "$release" "$APP_DIR"'
	];
	const at = order.map((word) => install.indexOf(word));
	assert.ok(
		at.every((i) => i >= 0),
		`install.sh lacks: ${order.filter((_, i) => at[i] < 0).join(' | ')}`
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at
	);
	// the link is written nowhere else, and never before the build
	assert.equal(install.match(/ln -sfn "\$NODE_DIR"/g), null);
	// the way back takes the Node back too, and every download goes through the helper with limits
	assert.match(fn('switch_back'), /point_node "\$NODE_BEFORE" "\$APP_DIR"/);
	const curls = install.split('\n').filter((l) => /\bcurl\b/.test(l) && !/^\s*#/.test(l));
	for (const line of curls)
		assert.ok(
			/^fetch\(\) \{|127\.0\.0\.1|apt_install|^#|curl -fsSL <url>/.test(line.trim()),
			`a download without the limits: ${line.trim()}`
		);
	assert.match(fn('fetch'), /--connect-timeout 20 --speed-limit 1024 --speed-time 60 --retry 3/);
});

// the first run of the new installer on a real system: install.sh named a function of its own
// `point_node <dir>`, the functions of update.sh loaded after it brought `point_node <dir> <app dir>`,
// and the switch stopped on an unset argument
test('a function install.sh and update.sh both name takes the same arguments in both', () => {
	const update = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../install/update.sh'),
		'utf8'
	);
	const named = (text) =>
		new Map(
			[...text.matchAll(/^(\w+)\(\) \{(?: # \1((?: <[^>]+>| \[[^\]]+\])*))?/gm)].map((f) => [
				f[1],
				(f[2] ?? '').match(/<[^>]+>/g)?.length ?? null
			])
		);
	const [mine, theirs] = [named(install), named(update)];
	const both = [...mine.keys()].filter((name) => theirs.has(name));
	assert.ok(both.includes('point_node') && both.includes('point_current'));
	for (const name of both) {
		if (mine.get(name) !== null && theirs.get(name) !== null)
			assert.equal(mine.get(name), theirs.get(name), `${name} takes other arguments in update.sh`);
		// every call in install.sh gives as many arguments as the widest of the two needs
		const need = Math.max(mine.get(name) ?? 0, theirs.get(name) ?? 0);
		const calls = install
			.split('\n')
			.filter((l) => new RegExp(`(^|[;&|] |\\t)${name} "`).test(l) && !l.includes(`${name}()`));
		for (const call of calls) {
			const given = call.slice(call.indexOf(`${name} `)).match(/"[^"]*"/g)?.length ?? 0;
			assert.ok(
				given >= need,
				`${name} is called with ${given} of ${need} arguments: ${call.trim()}`
			);
		}
	}
});

// measured 2026-12-24 in a 1 GB system with an application, a database and Docker: the build of an
// update takes about 700 MB more, the kernel ended it within seconds, and with swap it went through
test('a server short of memory gets a swap file for the build, and only for the build', () => {
	const dir = tempDir('atc-swap-');
	try {
		const log = join(dir, 'calls.log');
		const bin = (name, body) => {
			writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
			chmodSync(join(dir, name), 0o755);
		};
		bin(
			'dd',
			`echo "dd $*" >> "${log}"; for a in "$@"; do case "$a" in of=*) : > "\${a#of=}" ;; esac; done`
		);
		bin('mkswap', `echo "mkswap $*" >> "${log}"`);
		bin('swapon', `echo "swapon $*" >> "${log}"; exit \${SWAPON_RC:-0}`);
		bin('swapoff', `echo "swapoff $*" >> "${log}"`);
		bin('systemd-detect-virt', 'exit ${IN_CONTAINER:-1}');
		const meminfo = (availableMb, swapMb) => {
			writeFileSync(
				join(dir, 'meminfo'),
				`MemTotal: 1000000 kB\nMemAvailable: ${availableMb * 1024} kB\nSwapTotal: 0 kB\nSwapFree: ${swapMb * 1024} kB\n`
			);
		};
		const file = join(dir, 'app/.build-swap');
		mkdirSync(join(dir, 'app'));
		const run = (env = {}) => {
			rmSync(log, { force: true });
			const r = spawnSync(
				'bash',
				[
					'-c',
					`set -euo pipefail\nlog() { echo "LOG $*"; }\nBUILD_SWAP=""\nBUILD_MB=1536\nUPDATE_MIN_MB=1792\nBUILD_CAP_MB=""\nBUILD_LEAVE_MB=256\nAPP_DIR=${dir}/app\ndie() { echo "DIE $*"; exit 7; }\n${fn('swap_off')}\n${fn('mem_free_mb')}\n${fn('build_swap')}\nbuild_swap "$0"\necho "SWAP=$BUILD_SWAP"\necho "CAP=$BUILD_CAP_MB"\nswap_off\necho "AFTER=$BUILD_SWAP"`,
					file
				],
				{
					encoding: 'utf8',
					env: {
						...process.env,
						...env,
						ATC_MEMINFO: join(dir, 'meminfo'),
						ATC_CGROUP: join(dir, 'cgroup'),
						PATH: `${dir}:${process.env.PATH}`
					}
				}
			);
			assert.equal(r.status, r.stdout.includes('DIE ') ? 7 : 0, r.stderr);
			return {
				out: r.stdout,
				calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
			};
		};
		// enough to give: nothing is touched
		meminfo(1000, 600);
		assert.deepEqual(run().calls, []);
		// a container at its limit on a machine with room: its own limit counts. An update is not
		// begun there, a first installation is (it has nothing to hold up)
		const cgroup = (name, text) => writeFileSync(join(dir, 'cgroup', `memory.${name}`), text);
		mkdirSync(join(dir, 'cgroup'));
		meminfo(6000, 16000);
		cgroup('max', `${8192 * 2 ** 20}\n`);
		cgroup('current', `${8000 * 2 ** 20}\n`);
		cgroup('stat', `anon 1\nactive_file ${200 * 2 ** 20}\ninactive_file ${100 * 2 ** 20}\n`);
		cgroup('swap.max', '0\n');
		cgroup('swap.current', '0\n');
		assert.match(run({ IN_CONTAINER: '0' }).out, /LOG uyarı: bellek dar \(492 MB boş\)/);
		writeFileSync(join(dir, 'app/current'), '');
		const notBegun = run({ IN_CONTAINER: '0' });
		assert.match(notBegun.out, /DIE güncelleme başlatılmadı: 492 MB bellek boş, en az 1792 MB/);
		assert.deepEqual(notBegun.calls, []);
		// regression: between the two limits the update began all the same,
		// and the build took what was left, until the server answered nobody
		cgroup('current', `${6792 * 2 ** 20}\n`);
		assert.match(run({ IN_CONTAINER: '0' }).out, /DIE güncelleme başlatılmadı: 1700 MB bellek boş/);
		// enough: it begins, and the kernel ends the build before it takes the last of the memory
		cgroup('current', `${6492 * 2 ** 20}\n`);
		assert.match(run({ IN_CONTAINER: '0' }).out, /^SWAP=\nCAP=1744\n/);
		rmSync(join(dir, 'app/current'));
		rmSync(join(dir, 'cgroup'), { recursive: true });
		// 600 MB to give: 1 GB of swap (in steps of 512 MB) while the build runs, gone after it
		meminfo(600, 0);
		const short = run();
		assert.deepEqual(short.calls, [
			`dd if=/dev/zero of=${file} bs=1M count=1024 status=none`,
			`mkswap ${file}`,
			`swapon ${file}`,
			`swapoff ${file}`
		]);
		assert.match(short.out, new RegExp(`SWAP=${file}\\nCAP=\\nAFTER=\\n`));
		assert.equal(existsSync(file), false);
		// a container cannot have swap of its own: a warning, and the build is tried as it is
		const inside = run({ IN_CONTAINER: '0' });
		assert.deepEqual(inside.calls, []);
		assert.match(inside.out, /LOG uyarı: bellek dar \(600 MB boş\) ve kapsayıcıda/);
		// a file system that takes no swap file: nothing is left behind
		const refused = run({ SWAPON_RC: '1' });
		assert.match(refused.out, /LOG uyarı: takas alanı açılamadı/);
		assert.match(refused.out, /SWAP=\n/);
		assert.equal(existsSync(file), false);
		// what a run that was cut left is switched off and removed first
		meminfo(4000, 0);
		writeFileSync(file, 'left');
		assert.deepEqual(run().calls, [`swapoff ${file}`]);
		assert.equal(existsSync(file), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('a build the kernel ended for memory is said to be that, with the swap file gone first', () => {
	const order = [
		'build_swap "$APP_DIR/.build-swap"',
		'kills="$(oom_kills)"',
		'build_release || built=$?',
		'\nswap_off\n',
		'derleme bellek yetmediği için sonlandırıldı'
	];
	const at = order.map((word) => install.indexOf(word));
	assert.ok(
		at.every((i) => i >= 0),
		order.filter((_, i) => at[i] < 0).join(' | ')
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at
	);
	assert.match(fn('build_release'), /MemoryMax=\$\{BUILD_CAP_MB:-0\}M/);
	assert.match(fn('build_release'), /NODE_OPTIONS="--max-old-space-size=\$BUILD_HEAP_MB"/);
	// every way out of the installer takes the swap file away
	assert.match(fn('cleanup'), /swap_off/);
	const counted = spawnSync('bash', ['-c', `${fn('oom_kills')}\noom_kills`], { encoding: 'utf8' });
	assert.match(counted.stdout.trim(), /^\d+$/);
});

// found by the first real run of the updater in CI's form: a release that failed once live was
// taken back by the installer itself, and the update ended as "failed, previous release still
// live" as if nothing had been switched
test('the updater is told when the installer switched and went back by itself', () => {
	assert.match(
		fn('switch_back'),
		/\[ -z "\$\{ATC_SWITCHED_BACK:-\}" \] \|\| : > "\$ATC_SWITCHED_BACK"/
	);
	const update = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../install/update.sh'),
		'utf8'
	);
	const order = [
		'export ATC_SWITCHED_BACK="$RUN_DIR/update-$ID.switched-back"',
		'rm -f "$ATC_SWITCHED_BACK"\n',
		'bash "$FROM/install.sh" --from "$FROM" --yes',
		'elif [ -e "$ATC_SWITCHED_BACK" ]; then',
		'"new release failed after the switch; previous release restored"'
	];
	const at = order.map((word) => update.indexOf(word));
	assert.ok(
		at.every((i) => i >= 0),
		order.filter((_, i) => at[i] < 0).join(' | ')
	);
	assert.deepEqual(
		[...at].sort((a, b) => a - b),
		at
	);
});

// regression: the copy made before the switch pushed the oldest one out, which was the very one the
// administrator had asked to go back to
test('going back to a copy of the database deletes none of the copies', () => {
	const line = install.split('\n').find((l) => l.includes('prune_snapshots /var/backups'));
	const run = (database) =>
		spawnSync(
			'bash',
			[
				'-c',
				`set -euo pipefail; DATABASE='${database}'; prune_snapshots() { echo pruned; }; ${line}`
			],
			{ encoding: 'utf8' }
		);
	assert.equal(run('/var/backups/atc-server/old.db').stdout, '');
	assert.equal(run('').stdout, 'pruned\n');
});

// regression: an update from the command line never told the panel, and what was changed while it
// could still go back was lost with the database
test('the panel is closed to changes until the installer can no longer go back', () => {
	const order = ['\tchanges_close\n\tSNAPSHOT=', '\nset +e\nchanges_open'].map((s) => {
		assert.ok(install.includes(s), s);
		return install.indexOf(s);
	});
	assert.ok(order[0] < order[1]);
	const back = fn('switch_back');
	assert.ok(back.indexOf('GOING_BACK=1') < back.indexOf('cleanup\n'));
	assert.ok(back.indexOf('db_restore') < back.lastIndexOf('changes_open'));
	const dir = tempDir('atc-closed-');
	try {
		const run = (body, before) => {
			if (before) writeFileSync(join(dir, 'changing.pid'), before);
			const parts = ['changes_close', 'changes_open'].map(fn).join('\n');
			const text = `set -euo pipefail\nCHANGING=${dir}/changing.pid\n${parts}\n${body}`;
			const r = spawnSync('bash', ['-c', text], { encoding: 'utf8' });
			assert.equal(r.stderr, '');
			return r.stdout.trim();
		};
		const show = 'cat "$CHANGING" 2>/dev/null || echo open';
		assert.equal(
			run(`changes_close; [ "$(cat "$CHANGING")" = $$ ]; changes_open; ${show}`),
			'open'
		);
		// a number that is another program's by now does not keep the mark from being written
		const own = '[ "$(cat "$CHANGING")" = $$ ]';
		assert.equal(run(`changes_close; ${own}; changes_open; ${show}`, String(process.pid)), 'open');
		// the updater that runs the installer gets its mark back, one that was killed does not
		const by = (pid) => `ATC_CHANGING_BY=${pid}; changes_close; ${own}; changes_open; ${show}`;
		assert.equal(run(by(process.pid)), String(process.pid));
		assert.equal(run(by(spawnSync('true').pid)), 'open');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// regression: going back restarted Caddy, and with it every site, although nothing of it had changed
test('going back leaves Caddy running unless what it runs with was changed', () => {
	const from = fn('switch_back');
	assert.match(from, /settings_back "\$TXN_DIR" "\$CONF_DIR" "\$CADDY_CONF"/);
	const end = from.split('\n').find((l) => l.includes('systemctl restart caddy'));
	const run = (same, active) => {
		const dir = tempDir('atc-back-');
		try {
			mkdirSync(join(dir, 'kept/conf'), { recursive: true });
			mkdirSync(join(dir, 'etc'));
			writeFileSync(join(dir, 'kept/caddy.conf'), 'a');
			writeFileSync(join(dir, 'atc.conf'), same ? 'a' : 'b');
			const body = `systemctl() { [ "$1" = is-active ] && return ${active ? 0 : 1}; echo "$*"; }
${fn('settings_back')}
CADDY_MOVED=0
settings_back ${join(dir, 'kept')} ${join(dir, 'etc')} ${join(dir, 'atc.conf')}
${end}`;
			return spawnSync('bash', ['-c', body], { encoding: 'utf8' }).stdout;
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
	assert.equal(run(true, true), '');
	assert.equal(run(false, true), 'restart caddy\n');
	assert.equal(run(true, false), 'restart caddy\n');
});

// regression: an older archive with a good checksum, offered under the newest name, was installed
test('install.sh refuses an archive of another version than the one it asked for', () => {
	const line = install.split('\n').find((l) => l.includes('"$version" = "$WANTED"'));
	assert.ok(line);
	const run = (version, wanted) =>
		spawnSync('bash', ['-uc', `die() { echo "$1" >&2; exit 1; }\n${line}\necho on`], {
			encoding: 'utf8',
			env: { PATH: process.env.PATH, version, ...(wanted === null ? {} : { WANTED: wanted }) }
		});
	assert.equal(run('1.2.3', '1.2.3').stdout, 'on\n');
	// a file given by hand has no name to compare with
	assert.equal(run('1.2.3', null).stdout, 'on\n');
	assert.equal(run('1.0.0', '1.2.3').status, 1);
	// (the check against the installed one follows it)
	assert.match(install, /\[ "\$RELEASE" = latest \] \|\| WANTED=\$RELEASE/);
});

// regression: the scripts of every package ran as root during an update
test('the build runs under an account of its own, and only named packages run a script', () => {
	const build = fn('build_release');
	assert.match(
		build,
		/setpriv --reuid="\$BUILD_USER" --regid="\$BUILD_USER" --clear-groups --no-new-privs/
	);
	assert.match(build, /-u ATC_GITHUB_TOKEN -u GITHUB_TOKEN/);
	assert.match(build, /npm ci --ignore-scripts/);
	// regression: node-gyp fetched the headers of Node from nodejs.org, and an installation failed
	// when that download did; they come with the Node that is installed
	assert.match(build, /npm_config_nodedir="[^"]*\$\(dirname .*npm rebuild /);
	const rebuilt = /npm rebuild ([a-z0-9@/ -]+?) --loglevel/.exec(build)[1].split(' ').sort();
	const { packages } = JSON.parse(
		readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../package-lock.json'), 'utf8')
	);
	// what a release keeps and Linux installs; a new one is added to install.sh after a look at it
	const needed = Object.entries(packages)
		.filter(([, p]) => p.hasInstallScript && !p.dev && !p.optional)
		.map(([path]) => path.replace(/^node_modules\//, ''))
		.sort();
	assert.deepEqual(rebuilt, needed);
	// nothing of that account is left running when the files become root's
	assert.ok(
		install.indexOf('pkill -KILL -u "$BUILD_USER"') < install.indexOf('chown -R root:root "$stage"')
	);
	assert.ok(
		install.indexOf('build_release || built=$?') < install.indexOf('pkill -KILL -u "$BUILD_USER"')
	);
});

// nginx on port 80 was found out when everything else was done: Caddy could not start, and the
// sites of a Caddy that was there before went off without a word
test('a first installation says what holds the web ports before it changes anything', () => {
	assert.ok(install.indexOf('|| web_free\n') < install.indexOf('log "Paketler"'));
	const dir = tempDir('atc-ports-');
	const row = (port, state) =>
		`   0: 00000000:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 ${state} 00000000:00000000\n`;
	const run = ({ tcp = '', tcp6 = '', owner = '', caddyfile, packaged = '', replace = '' }) => {
		writeFileSync(join(dir, 'tcp'), `  sl  local_address rem_address   st\n${tcp}`);
		writeFileSync(join(dir, 'tcp6'), `  sl  local_address rem_address   st\n${tcp6}`);
		const file = join(dir, 'Caddyfile');
		rmSync(file, { force: true });
		if (caddyfile !== undefined) writeFileSync(file, caddyfile);
		return spawnSync(
			'bash',
			[
				'-c',
				[
					'set -euo pipefail',
					'die() { echo "$*" >&2; exit 1; }',
					'ss() { [ -z "$OWNER" ] || echo "LISTEN 0 511 *:80 *:* users:((\\"$OWNER\\",pid=1,fd=6))"; }',
					'dpkg-query() { [ -n "$PACKAGED" ] && echo " /etc/caddy/Caddyfile $PACKAGED"; }',
					'listens() {' + install.split('\nlistens() {')[1].split('\n}\n')[0] + '\n}',
					install.split('\n').find((l) => l.startsWith('listener() {')),
					...['own_caddyfile', 'web_free'].map(
						(f) => `${f}() {` + install.split(`\n${f}() {`)[1].split('\n}\n')[0] + '\n}'
					),
					'web_free; echo free'
				].join('\n')
			],
			{
				encoding: 'utf8',
				env: {
					...process.env,
					ATC_PROC_NET: dir,
					ATC_CADDYFILE: file,
					OWNER: owner,
					PACKAGED: packaged,
					REPLACE_CADDY: replace
				}
			}
		);
	};
	try {
		assert.equal(run({}).stdout, 'free\n');
		// a connection to port 80 of another server, and port 8080, are not port 80 taken
		assert.equal(run({ tcp: row(80, '01') + row(8080, '0A') }).stdout, 'free\n');
		assert.match(run({ tcp: row(80, '0A'), owner: 'nginx' }).stderr, /^80 portunu .*\(nginx\)/);
		assert.match(run({ tcp6: row(443, '0A') }).stderr, /^443 portunu .*adı okunamadı/);
		// the package's own, or the one a cut installation left behind
		assert.equal(run({ tcp6: row(80, '0A'), owner: 'caddy' }).stdout, 'free\n');
		const text = ':80 {\n}\n';
		const sum = spawnSync('md5sum', { input: text, encoding: 'utf8' }).stdout.split(' ')[0];
		assert.equal(run({ caddyfile: text, packaged: sum }).stdout, 'free\n');
		assert.match(run({ caddyfile: 'ornek.com {\n}\n', packaged: sum }).stderr, /--replace-caddy/);
		assert.match(run({ caddyfile: text }).stderr, /--replace-caddy/);
		assert.equal(run({ caddyfile: text, replace: '1' }).stdout, 'free\n');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const shellFunction = (name) =>
	`${name}() {` + install.split(`\n${name}() {`)[1].split('\n}\n')[0] + '\n}';

// regression: apt took iptables-persistent away for ufw, and with it the rules of the server
test('a first installation stops at a firewall ufw would push out, and removes no package', () => {
	assert.ok(install.indexOf('|| firewall_free\n') < install.indexOf('log "Paketler"'));
	for (const line of install.split('\n').filter((l) => / install -y /.test(l)))
		assert.match(line, /--no-remove/);
	const run = (installed) =>
		spawnSync(
			'bash',
			[
				'-c',
				[
					'set -euo pipefail',
					'die() { echo "$*" >&2; exit 1; }',
					`dpkg-query() { [ "\${!#}" = "${installed}" ] && echo -n installed; }`,
					shellFunction('firewall_free'),
					'firewall_free; echo free'
				].join('\n')
			],
			{ encoding: 'utf8' }
		);
	assert.equal(run('ufw').stdout, 'free\n');
	assert.match(run('iptables-persistent').stderr, /iptables-persistent.*hiçbir şey değiştirilmedi/);
	assert.match(run('netfilter-persistent').stderr, /netfilter-persistent/);
});

// regression: a system without systemd, or with the panel's port taken, was found out after the
// minutes of the build
test('a first installation asks for systemd and for its own port before it changes anything', () => {
	assert.ok(install.indexOf('can_run "$first_port"') < install.indexOf('log "Paketler"'));
	const dir = tempDir('atc-can-run-');
	try {
		const run = (port, systemd = dir) => {
			writeFileSync(join(dir, 'tcp'), '   0: 0100007F:0F3C 00000000:0000 0A 0\n');
			writeFileSync(join(dir, 'tcp6'), '');
			return spawnSync(
				'bash',
				[
					'-c',
					[
						'set -euo pipefail',
						'die() { echo "$*" >&2; exit 1; }',
						'listener() { echo python3; }',
						shellFunction('listens'),
						shellFunction('can_run'),
						'can_run "$1"; echo ok'
					].join('\n'),
					'bash',
					String(port)
				],
				{ encoding: 'utf8', env: { ...process.env, ATC_PROC_NET: dir, ATC_SYSTEMD: systemd } }
			);
		};
		assert.equal(run(4100).stdout, 'ok\n');
		assert.match(run(3900).stderr, /^3900 portunu .*\(python3\).*--port/);
		assert.match(run(4100, join(dir, 'none')).stderr, /systemd çalışmıyor/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// regression: `--port` with nothing after it ended in "$2: unbound variable", and `--help` in an
// error of sed when the script came through a pipe
test('an option without its value and the help are answered in words', () => {
	const run = (...args) =>
		spawnSync('bash', ['-s', '--', ...args], { input: install, encoding: 'utf8' });
	assert.match(run('--port').stderr, /--port bir değer ister/);
	assert.match(run('--domain').stderr, /--domain bir değer ister/);
	const help = run('--help');
	assert.equal(help.status, 0);
	for (const [, option] of install.matchAll(/^\t\t(--[a-z-]+)\) /gm))
		assert.ok(help.stdout.includes(option), option);
});

// regression: the key of a package repository was trusted whatever it was
test('a repository key is taken only when it is the one known', { skip: noGpg() }, () => {
	const dir = tempDir('atc-key-');
	const gpg = (...args) =>
		spawnSync('gpg', ['--batch', '--homedir', dir, '--passphrase', '', ...args], {
			encoding: 'utf8'
		});
	try {
		chmodSync(dir, 0o700);
		for (const name of ['one', 'two']) gpg('--quick-gen-key', name, 'ed25519', 'sign', 'never');
		const print = (name) =>
			/^fpr:+([0-9A-F]+):/m.exec(gpg('--with-colons', '--list-keys', name).stdout)[1];
		const check = (file, fingerprint) =>
			spawnSync('bash', [
				'-c',
				`${shellFunction('key_is')}\nkey_is "$1" "$2"`,
				'bash',
				file,
				fingerprint
			]).status === 0;
		const one = join(dir, 'one.asc');
		const both = join(dir, 'both.asc');
		writeFileSync(one, gpg('--armor', '--export', 'one').stdout);
		writeFileSync(both, gpg('--armor', '--export').stdout);
		assert.equal(check(one, print('one')), true);
		assert.equal(check(one, print('two')), false);
		assert.equal(check(both, print('one')), false);
	} finally {
		spawnSync('gpgconf', ['--homedir', dir, '--kill', 'all']);
		rmSync(dir, { recursive: true, force: true });
	}
});
function noGpg() {
	return spawnSync('gpg', ['--version']).status === 0 ? false : 'no gpg here';
}

// regression: the command the documents name first was put in place only after a healthy start
test('a first installation that fails at the end leaves `atc doctor` there', () => {
	const early = install.indexOf('if [ -z "$PREV" ] && [ -f "$release/install/atc" ]');
	assert.ok(early > 0 && early < install.indexOf('log "Yapılandırma"'));
});

// regression: the way back was written once in the installer and once in the updater, and the two had
// come apart: the installer said nothing when the settings of before could not be put back
test('the installer and the updater go back with the same functions', () => {
	const update = readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), '../install/update.sh'),
		'utf8'
	);
	const from = (text, name) =>
		text.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm'))?.[0];
	const names = [
		'units_from',
		'settings_back',
		'settings_lost',
		'panel_answers',
		'panel_up',
		'schema_missing',
		'copy_fits',
		'copy_for'
	];
	const library = update.slice(0, update.indexOf('[ "${ATC_UPDATE_LIB:-}" = 1 ] && return 0'));
	const loaded = install.indexOf('. "$stage/install/update.sh"');
	for (const name of names) {
		assert.ok(from(library, name), `${name} is not in the part of update.sh that is loaded`);
		assert.equal(from(install, name), from(library, name), name);
		// after the release's file is loaded: that of an older release would replace it
		assert.ok(install.indexOf(`\n${name}() {`) > loaded, name);
	}
	assert.match(fn('switch_back'), /units_from "\$PREV"/);
	assert.match(fn('switch_back'), /panel_up "\$panel_port" "\$prev_version"/);
});

/** The part of the installer from one line to another, run in bash after `before`. */
const part = (from, to, before, ...args) => {
	const start = install.indexOf(from);
	assert.ok(start >= 0, from);
	const body = install.slice(start, install.indexOf(to, start) + to.length);
	return spawnSync('bash', ['-c', `${before}\n${body}`, 'install', ...args], {
		encoding: 'utf8',
		env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` }
	});
};

// regression: `--release <older one>` put a release in use that asks the database for what a
// migration had dropped: it answered the health check and failed at the first page that looked there
test('an older release that cannot read the database is refused before the build', () => {
	const dir = tempDir('atc-older-');
	const schema = (name, tags, cols) => {
		mkdirSync(join(dir, name, 'drizzle/meta'), { recursive: true });
		const entries = tags.map((tag, idx) => ({ idx, tag, when: 1000 * (idx + 1) }));
		writeFileSync(join(dir, name, 'drizzle/meta/_journal.json'), JSON.stringify({ entries }));
		const app = { name: 'app', columns: Object.fromEntries(cols.map((c) => [c, { name: c }])) };
		writeFileSync(
			join(dir, name, `drizzle/meta/000${tags.length - 1}_snapshot.json`),
			JSON.stringify({ tables: { app } })
		);
	};
	schema('old', ['0000_init'], ['id', 'note']);
	schema('new', ['0000_init', '0001_drop_note'], ['id']);
	const sql = (file, text) =>
		spawnSync('python3', [
			'-c',
			'import sqlite3,sys; sqlite3.connect(sys.argv[1]).executescript(sys.argv[2])',
			join(dir, file),
			`CREATE TABLE __drizzle_migrations (created_at numeric); ${text}`
		]);
	sql('panel.db', 'CREATE TABLE app (id); INSERT INTO __drizzle_migrations VALUES (1000), (2000);');
	sql('copy.db', 'CREATE TABLE app (id, note); INSERT INTO __drizzle_migrations VALUES (1000);');
	const ask = (stage, running, database = '') =>
		part(
			'# A release from before a migration that dropped',
			'\n\tfi\nfi\n',
			[
				'set -euo pipefail',
				`ATC_UPDATE_LIB=1 . "${join(dirname(fileURLToPath(import.meta.url)), '../install/update.sh')}"`,
				'die() { echo "$2" >&2; exit 1; }',
				`copy_for() { echo named; }`,
				`DB="$1/panel.db" stage="$1/${stage}" PREV="$1/${running}" version=1 DATABASE="${database && join(dir, database)}"`
			].join('\n'),
			dir
		);
	const refused = ask('old', 'new');
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /cannot read it; nothing was changed.*--database named/s);
	assert.equal(ask('old', 'new', 'copy.db').status, 0);
	assert.match(ask('old', 'new', 'panel.db').stderr, /not found/);
	// an update is not asked about what its own migrations are going to add
	const ahead = ask('new', 'old');
	assert.equal(ahead.status, 0, ahead.stderr);
});

// regression: `atc update` built the new release with the Node the installer of the old one named,
// and took none of the steps the new one brought
test('a newer release is installed by its own installer', () => {
	const dir = tempDir('atc-hand-');
	for (const [name, version] of [
		['running', '1.2.0'],
		['stage', '1.10.0']
	]) {
		mkdirSync(join(dir, name));
		writeFileSync(join(dir, name, 'package.json'), JSON.stringify({ version }));
	}
	writeFileSync(join(dir, 'stage/install.sh'), 'printf "<%s>" "$@"; exit 7');
	const go = (version, wanted = version) => {
		const start = install.indexOf('if [ -n "${WANTED:-}" ] && [ -f "$0" ]');
		const body = install.slice(start, install.indexOf('\nfi\n', start) + 4);
		writeFileSync(
			join(dir, 'running/install.sh'),
			`set -euo pipefail\nlog() { :; }\nstage="${dir}/stage" version=${version} WANTED=${wanted} REPLACE_CADDY="" DATABASE="" SETUP_ARGS=(--yes)\n${body}\necho stays`
		);
		return spawnSync('bash', [join(dir, 'running/install.sh')], {
			encoding: 'utf8',
			env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` }
		});
	};
	const handed = go('1.10.0');
	assert.equal(handed.stdout, `<--from><${dir}/stage><--yes>`, handed.stderr);
	// what it ended with is what the update ended with
	assert.equal(handed.status, 7);
	assert.equal(go('1.2.0').stdout.trim(), 'stays');
	assert.equal(go('1.1.0').stdout.trim(), 'stays');
	// from a folder (--from) the installer that runs is the one of that folder
	assert.equal(go('1.10.0', '').stdout.trim(), 'stays');
});

// regression: the disk was full when the record was to say that the release had answered: the update
// ended as a failed one and was taken back, or the next restart took it back
test('a healthy release stays although its record cannot be written', () => {
	const start = install.indexOf('\ntxn_phase healthy');
	const body = install.slice(start, install.indexOf('\nreturn 0\n', start) + 10);
	assert.ok(start > 0 && body.length > 200);
	const text = `set -euo pipefail
log() { :; }; changes_open() { :; }; bash() { return 1; }; node() { return 1; }; install() { return 1; }
txn_phase() { return 1; }; txn_end() { echo gone; }
APP_DIR=/nonexistent release="$1" version=1 PREV=""
end() {
${body}}
end`;
	const r = spawnSync('bash', ['-c', text, 'install', tempDir('atc-healthy-')], {
		encoding: 'utf8'
	});
	assert.equal(r.status, 0, r.stderr);
	// left as it was, the record would take the release back at the next restart
	assert.match(r.stdout, /^gone$/m);
});

// regression: a server whose data was kept but that had no release (a cut installation, a removal that
// keeps the data) was treated as an update of a release that is not there: the trial failed, and the
// way back made `current` a link to itself
test('install.sh takes only a release that is there for the one before', () => {
	const line = install.split('\n').find((l) => l.startsWith('PREV='));
	const dir = tempDir('atc-prev-');
	const prev = () => {
		const r = spawnSync(
			'bash',
			['-c', `set -euo pipefail\nAPP_DIR="$1"\n${line}\necho "[$PREV]"`, 'x', dir],
			{ encoding: 'utf8' }
		);
		assert.equal(r.status, 0, r.stderr);
		return r.stdout.trim();
	};
	assert.equal(prev(), '[]');
	symlinkSync(join(dir, 'gone'), join(dir, 'current'));
	assert.equal(prev(), '[]');
	rmSync(join(dir, 'current'));
	mkdirSync(join(dir, 'releases/1.0.0'), { recursive: true });
	symlinkSync(join(dir, 'releases/1.0.0'), join(dir, 'current'));
	assert.match(prev(), /\/releases\/1\.0\.0\]$/);
});

// regression: a Caddy program without a service counted as installed, and the installation ended with
// "Unit caddy.service not found"
test('install.sh installs Caddy when there is only its program and no service', () => {
	const line = install.split('\n').find((l) => l.startsWith('caddy_ready() {'));
	const ready = (program, service) =>
		spawnSync('bash', [
			'-c',
			`set -euo pipefail\ncommand() { return ${program}; }\nsystemctl() { return ${service}; }\n${line}\ncaddy_ready`
		]).status;
	assert.equal(ready(0, 0), 0);
	assert.notEqual(ready(0, 1), 0);
	assert.notEqual(ready(1, 1), 0);
	assert.match(install, /\nif ! caddy_ready; then\n/);
});
