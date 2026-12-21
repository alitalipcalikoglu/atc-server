// A first installation has no /etc/atc-server/panel.env until its setup step writes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
	const dir = mkdtempSync(join(tmpdir(), 'atc-install-'));
	try {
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
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// an install stopped with 403 halfway: each file was one more request to the API, which answers an
// address without a token 60 times an hour
test('install.sh takes the files of a public release from outside the API', () => {
	const code = /urls=\$\(printf '%s' "\$meta" \| ATC_WITH_TOKEN=\S+ node -e '([^']+)'/.exec(
		install
	);
	assert.ok(code);
	const name = 'atc-server-1.0.0.tar.gz';
	const input = JSON.stringify({
		tag_name: 'v1.0.0',
		assets: [`${name}.sha256`, name, `${name}.sig`].map((n) => ({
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
	const at = (base) => [...['', '.sha256', '.sig'].map((x) => `${base}/${name}${x}`), 'v1.0.0'];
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
	assert.match(install, /node" --max-old-space-size=256 --use-system-ca \\\n\t+server\/index\.mjs/);
});
