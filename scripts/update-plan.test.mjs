// regression: `npm run update` without an argument could not install the newest release
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { releaseFor, updatePlan, updateSource } from './lib/update-plan.mjs';
import { seal } from './lib/rekey-core.mjs';

const appDir = '/opt/atc-server';
const having = (...paths) => ({ appDir, exists: (p) => paths.includes(p) });

test('a named source is installed from', () => {
	assert.deepEqual(updatePlan({ from: '/tmp/rel', ...having() }), {
		installer: '/tmp/rel/install.sh',
		args: ['--from', '/tmp/rel', '--yes']
	});
});

test('a kept source checkout is used when nothing is named', () => {
	assert.deepEqual(updatePlan(having(`${appDir}/src/install.sh`, `${appDir}/current/install.sh`)), {
		installer: `${appDir}/src/install.sh`,
		args: ['--from', `${appDir}/src`, '--yes']
	});
});

test('otherwise the newest release is installed by the installer in use', () => {
	assert.deepEqual(updatePlan(having(`${appDir}/current/install.sh`)), {
		installer: `${appDir}/current/install.sh`,
		args: ['--release', 'latest', '--yes']
	});
	assert.equal(updatePlan(having()), null);
});

test('the installer takes these arguments and checks the sum of a release', () => {
	const installSh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
	assert.match(installSh, /--release\) RELEASE="\$2"/);
	assert.match(installSh, /sha256sum -c --quiet/);
});

// regression: `atc update` asked the built-in repository for its newest release, whatever repository,
// token or waiting time the panel had been given
test('the release comes from where the panel takes its own', async () => {
	const Database = createRequire(import.meta.url)('better-sqlite3');
	const key = Buffer.alloc(32, 1).toString('base64');
	const db = new Database(':memory:');
	db.exec('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)');
	assert.equal(updateSource(db, key), null);
	const set = (value) =>
		db
			.prepare("INSERT OR REPLACE INTO setting VALUES ('update_source', ?)")
			.run(JSON.stringify(value));
	set({ repo: 'me/fork', tokenEnc: seal('secret', key), settled: true });
	const source = updateSource(db, key);
	assert.deepEqual(source, {
		repo: 'me/fork',
		token: 'secret',
		includePrerelease: false,
		settled: true
	});
	assert.deepEqual(
		updatePlan({ ...having(`${appDir}/current/install.sh`), repo: source.repo, release: 'v2.0.0' })
			.args,
		['--release', 'v2.0.0', '--repo', 'me/fork', '--yes']
	);
	// a token that does not open is said, not left out
	assert.throws(() => updateSource(db, Buffer.alloc(32, 2).toString('base64')), /token/);

	const day = 24 * 3600_000;
	const release = (tag_name, days, more = {}) => ({
		tag_name,
		body: '',
		published_at: new Date(Date.now() - days * day).toISOString(),
		prerelease: false,
		draft: false,
		...more
	});
	const asked = [];
	const github = (url, init) => {
		asked.push([url, init.headers.authorization]);
		return Promise.resolve(Response.json([release('v2.1.0', 1), release('v2.0.0', 9)]));
	};
	assert.equal(await releaseFor(source, github), 'v2.0.0');
	assert.deepEqual(asked, [
		['https://api.github.com/repos/me/fork/releases?per_page=100', 'Bearer secret']
	]);
	const only = () => Promise.resolve(Response.json([release('v2.1.0', 1)]));
	assert.equal(await releaseFor(source, only), null);
	assert.equal(await releaseFor({ ...source, settled: false }, only), 'latest');
	const refused = () => Promise.resolve(new Response('', { status: 403 }));
	await assert.rejects(releaseFor(source, refused), /403/);
});
