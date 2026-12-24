// audit 2026-12-23: `npm run update` without an argument could not install the newest release
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { updatePlan } from './lib/update-plan.mjs';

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

test('otherwise the newest signed release is installed by the installer in use', () => {
	assert.deepEqual(updatePlan(having(`${appDir}/current/install.sh`)), {
		installer: `${appDir}/current/install.sh`,
		args: ['--release', 'latest', '--yes']
	});
	assert.equal(updatePlan(having()), null);
});

test('the installer takes these arguments and checks the signature of a release', () => {
	const installSh = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
	assert.match(installSh, /--release\) RELEASE="\$2"/);
	assert.match(installSh, /ssh-keygen -Y verify/);
});
