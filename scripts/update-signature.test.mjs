import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('..', import.meta.url).pathname;

// install.sh runs on its own (curl | bash), so it carries a copy of the key
test('install.sh checks releases with the key in install/release-key.pub', () => {
	const key = readFileSync(join(root, 'install/release-key.pub'), 'utf8').trim();
	assert.ok(readFileSync(join(root, 'install.sh'), 'utf8').includes(`RELEASE_KEY='${key}'`));
});

test('an update installs only a package signed with the key of the running release', () => {
	const dir = mkdtempSync(join(tmpdir(), 'atc-sign-'));
	try {
		const key = join(dir, 'key.pem');
		execFileSync('openssl', ['genpkey', '-algorithm', 'ed25519', '-out', key]);
		const other = join(dir, 'other.pem');
		execFileSync('openssl', ['genpkey', '-algorithm', 'ed25519', '-out', other]);
		// the running release with its public key
		const app = join(dir, 'app');
		mkdirSync(join(app, 'releases/1.0.0/install'), { recursive: true });
		execFileSync('openssl', [
			'pkey',
			'-in',
			key,
			'-pubout',
			'-out',
			join(app, 'releases/1.0.0/install/release-key.pub')
		]);
		execFileSync('ln', ['-s', join(app, 'releases/1.0.0'), join(app, 'current')]);
		// the new release: its installer fails on purpose, so a passed check ends in the build phase
		const src = join(dir, 'src/atc-server-2.0.0');
		mkdirSync(src, { recursive: true });
		writeFileSync(join(src, 'package.json'), '{"version":"2.0.0"}');
		writeFileSync(join(src, 'install.sh'), 'exit 1\n');
		const tar = join(dir, 'release.tar.gz');
		execFileSync('tar', ['-czf', tar, '-C', join(dir, 'src'), 'atc-server-2.0.0']);
		const sign = (pem, out) =>
			execFileSync('openssl', [
				'pkeyutl',
				'-sign',
				'-inkey',
				pem,
				'-rawin',
				'-in',
				tar,
				'-out',
				out
			]);
		sign(key, join(dir, 'good.sig'));
		sign(other, join(dir, 'bad.sig'));
		const run = (id, ...args) => {
			const env = {
				...process.env,
				ATC_APP_DIR: app,
				ATC_RUN_DIR: join(dir, 'run'),
				ATC_LOG_DIR: join(dir, 'log')
			};
			spawnSync(
				'bash',
				[join(root, 'install/update.sh'), '--id', id, '--url', `file://${tar}`, ...args],
				{ env }
			);
			return JSON.parse(readFileSync(join(dir, 'run', `update-${id}.json`), 'utf8'));
		};
		const sig = (name) => ['--sig-url', `file://${join(dir, name)}`];
		assert.match(run('bad', ...sig('bad.sig')).error, /signature check failed/);
		assert.match(run('none', '--require-signature').error, /no signature/);
		assert.equal(run('good', ...sig('good.sig'), '--require-signature').phase, 'build');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
