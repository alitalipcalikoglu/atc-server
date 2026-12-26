// The server accounts and SSH keys of the browser tests (security-fake.ts), held to a real system: the
// same steps go to both, and what is refused, with which code, and what is there afterwards have to
// be the same (review 2026-12-26: only the shape of the answers was checked). Root only; the
// accounts carry the test's own name and are removed again, nobody else's is touched.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checked } from '#lib/server/agent/checked.js';
import { fakeAgent, resetFakeSecurity } from '#lib/server/security/security-fake.js';
import { answersOf, checkoutAgent, needs, quietly, type AgentStep } from './lib.js';

const ready = process.getuid?.() === 0 && existsSync('/usr/sbin/sshd');
needs(ready, 'accounts-contract.real: skipped, it needs root and sshd');

const NAME = 'atc-t-one';
const NONE = 'atc-t-none';
/** An admin who can sign in: whether the other may go does not hang on who else the server has. */
const ADMIN = 'atc-t-admin';

/** The line of a key made for the test, and its fingerprint. */
function newKey(dir: string): [line: string, fingerprint: string] {
	const file = join(dir, 'key');
	execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'me@laptop', '-f', file]);
	const said = execFileSync('ssh-keygen', ['-lf', `${file}.pub`], { encoding: 'utf8' });
	return [readFileSync(`${file}.pub`, 'utf8').trim(), said.split(' ')[1]];
}

const account = (name: string) => ({
	name,
	home: `/home/${name}`,
	shell: '/bin/bash',
	system: false
});
const ours = (a: { users: { name: string; home: string; shell: string }[] }) =>
	a.users.filter((u) => u.name.startsWith('atc-t-')).map((u) => [u.name, u.home, u.shell]);
const groups = (a: { groups: string[]; sudo: boolean }) => [...a.groups].sort();
const keys = (a: { keys: { type: string; bits: number; comment: string }[] }) =>
	a.keys.map((k) => [k.type, k.bits, k.comment]);
const steps = (line: string, fingerprint: string): AgentStep[] => [
	['users.create', account(ADMIN)],
	['users.setPassword', { name: ADMIN, password: 'long-enough-1' }],
	['users.setSudo', { name: ADMIN, sudo: true }],
	['users.create', account(NAME)],
	['users.create', account(NAME)],
	['users.create', account('root')],
	['users.list', {}, ours],
	['users.groups', { name: NAME }, groups],
	['users.groups', { name: NONE }, groups],
	['users.setPassword', { name: NAME, password: 'long-enough-1' }],
	['users.setPassword', { name: 'root', password: 'long-enough-1' }],
	['users.setPassword', { name: NONE, password: 'long-enough-1' }],
	['users.setSudo', { name: NAME, sudo: true }],
	['users.groups', { name: NAME }, groups],
	['users.setSudo', { name: NAME, sudo: false }],
	['users.groups', { name: NAME }, groups],
	['users.setSudo', { name: 'root', sudo: false }],
	['users.setSudo', { name: NONE, sudo: true }],
	['ssh.keys.list', { user: NAME }, keys],
	['ssh.keys.list', { user: NONE }, keys],
	['ssh.keys.add', { user: NAME, key: 'not a public key at all' }],
	['ssh.keys.add', { user: NONE, key: line }],
	['ssh.keys.add', { user: NAME, key: line }, (a: { key: { fingerprint: string } }) => a.key],
	['ssh.keys.add', { user: NAME, key: line }],
	['ssh.keys.list', { user: NAME }, keys],
	['ssh.keys.remove', { user: NAME, fingerprint: 'SHA256:of-no-key-of-this-account' }],
	['ssh.keys.remove', { user: NONE, fingerprint }],
	['ssh.keys.remove', { user: NAME, fingerprint }],
	['ssh.keys.list', { user: NAME }, keys],
	['users.delete', { name: 'root' }],
	['users.delete', { name: NONE }],
	['users.delete', { name: NAME, removeHome: true }],
	['users.delete', { name: NAME, removeHome: true }],
	['users.list', {}, ours]
];

const sweep = () => {
	for (const name of [NAME, ADMIN])
		quietly(() => execFileSync('userdel', ['-r', name], { stdio: 'ignore' }));
};

describe.skipIf(!ready)('the accounts of the browser tests', () => {
	let dir = '';
	beforeAll(() => {
		sweep();
		dir = mkdtempSync(join(tmpdir(), 'atc-real-key-'));
	});
	afterAll(() => {
		sweep();
		rmSync(dir, { recursive: true, force: true });
	});

	it('answer every step as a real system does', async () => {
		const all = steps(...newKey(dir));
		const real = await answersOf(await checkoutAgent(), all);
		resetFakeSecurity();
		expect(await answersOf(checked(fakeAgent), all)).toEqual(real);
		// the steps reach what they are for: some are refused, each for its own reason
		const codes = real.map((l) => /refused: (\w+)$/.exec(l)?.[1]).filter(Boolean);
		expect(new Set(codes)).toEqual(
			new Set(['conflict', 'forbidden', 'not_found', 'bad_request', 'exec_failed'])
		);
	});
});
