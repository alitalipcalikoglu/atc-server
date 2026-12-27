// TEST ONLY: another server as the agent finds it over SSH. Its panel answers on 127.0.0.1 at the
// port that was given for SSH, so a test can put one there.
import { refuse, str } from './fake-host.ts';

export const FAKE_HOST_KEY = `ssh-ed25519 ${'A'.repeat(68)}`;
export const FAKE_PAIR_TOKEN = 'atc_pairedPairedPairedPairedPairedPaired0123';
export const FAKE_SETUP_TOKEN = 'ab'.repeat(32);

const installed = new Set<string>();

export function handleRemote(
	op: string,
	p: Record<string, unknown>,
	say: (event: string, data: unknown) => void
): Record<string, unknown> | null {
	const at = `${str(p.host)}:${str(p.port)}`;
	const login = p.login as { password?: string } | undefined;
	if (op.startsWith('remote.') && p.host === 'asleep.test')
		refuse('unavailable', 'connect to host asleep.test port 22: Connection refused');
	if (login?.password === 'wrong') refuse('forbidden', 'Permission denied (publickey,password).');
	switch (op) {
		case 'remote.hostKeys':
			return { keys: [{ key: FAKE_HOST_KEY, fingerprint: 'SHA256:e2eFingerprint' }] };
		case 'remote.check':
			return {
				os: 'Ubuntu 24.04.3 LTS',
				root: p.user === 'nosudo' ? 'none' : 'self',
				installed: installed.has(at) ? '9.9.9' : null
			};
		case 'remote.install':
			say('log', { line: '==> Paketler' });
			installed.add(at);
			return { ok: true };
		case 'remote.pair':
			return {
				token: FAKE_PAIR_TOKEN,
				url: `http://127.0.0.1:${str(p.port)}`,
				setupToken: FAKE_SETUP_TOKEN
			};
		case 'remote.unpair':
			return { ok: true };
		default:
			return null;
	}
}
