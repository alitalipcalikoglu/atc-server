import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BUSY_PORT, rerunBusy, TRIES, verdict } from './rerun-busy-port.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const busy = (name = 'install') => ({
	name,
	conclusion: 'failure',
	log: '443 portunu başka bir program kullanıyor (outbound-proxy). Panel ve siteler…'
});
const broken = { name: 'e2e', conclusion: 'failure', log: 'Error: expect(received)' };
const good = { name: 'lint', conclusion: 'success', log: null };

test('the refusal it looks for is the one the installer writes', () => {
	const line = read('install.sh')
		.split('\n')
		.find((l) => l.includes('portunu başka bir program kullanıyor'));
	const said = line.replace('$port', '443').replace(/\$\{name:-[^}]*\}/, 'outbound-proxy');
	assert.match(said, BUSY_PORT);
	// the installer itself lets no program through for its name
	assert.ok(!read('install.sh').includes('outbound-proxy'));
});

test('runs again only what failed for the port alone', () => {
	assert.equal(verdict([good, busy(), busy('update')]).again, true);
	assert.deepEqual(verdict([busy(), broken]), {
		again: false,
		why: 'failed for another reason: e2e'
	});
	assert.equal(verdict([{ ...broken, log: null }]).again, false);
	assert.equal(verdict([good, { ...good, conclusion: 'cancelled' }]).again, false);
	// a server whose port something else holds is a real failure
	assert.equal(
		verdict([{ ...busy(), log: busy().log.replace('outbound-proxy', 'nginx') }]).again,
		false
	);
});

test('stops when it passed, when something else fails, and after its tries', async () => {
	const go = async (rounds) => {
		let reruns = 0;
		await rerunBusy({
			jobs: () => Promise.resolve(rounds[Math.min(reruns, rounds.length - 1)]),
			rerun: () => Promise.resolve(void reruns++),
			ended: () => Promise.resolve(),
			say: () => undefined
		});
		return reruns;
	};
	assert.equal(await go([[busy()], [good]]), 1);
	assert.equal(await go([[busy()], [broken]]), 1);
	assert.equal(await go([[busy()]]), TRIES);
});

// regression: a run started again by hand ended this one with an error
test('a run that somebody started again already is waited for; another refusal is an error', async () => {
	const go = (refusal) => {
		let round = 0;
		return rerunBusy({
			jobs: () => Promise.resolve(round === 0 ? [busy()] : [good]),
			rerun: () => Promise.reject(new Error(refusal)),
			ended: () => Promise.resolve(void round++),
			say: () => undefined
		}).then(() => round);
	};
	assert.equal(await go('HTTP 403 {"message":"This workflow is already running"}'), 1);
	await assert.rejects(go('HTTP 403 {"message":"Resource not accessible by integration"}'));
});

test('the workflow follows ci on main, with the code of main and no more rights than it needs', () => {
	const flow = read('.github/workflows/rerun-busy-port.yml');
	assert.match(flow, /workflows: \[ci\]/);
	assert.match(read('.github/workflows/ci.yml'), /^name: ci$/m);
	assert.match(flow, /permissions:\n {2}actions: write\n {2}contents: read\n/);
	assert.ok(!/ref:|head_sha/.test(flow), 'never checks out what the run was of');
	for (const [, action] of flow.matchAll(/uses: \S+@(\S+)/g))
		assert.match(action, /^[0-9a-f]{40}$/);
});
