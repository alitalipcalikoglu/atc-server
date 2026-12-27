// Another server over SSH: the host key it shows, what is on it, the installer of this release and
// a key of its panel. The secrets of the login are files in a folder only root reads, for as long as
// one call takes; nothing of them is in an argument, and nothing is kept.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import type { RemoteLogin } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { INSTALL_DIR, PROGRAM_DIR } from '../../../src/lib/shared/paths.ts';
import { exec, execLines } from '../exec.ts';
import { RUN_DIR } from '../run-sweep.ts';
import { defineOp, type OpContext } from './registry.ts';

const ASKPASS = process.env.ATC_SSH_ASKPASS ?? `${INSTALL_DIR}/ssh-askpass`;
const INSTALLER = process.env.ATC_INSTALLER ?? `${PROGRAM_DIR}/current/install.sh`;

/** The best first: what is confirmed is one key, and only that one is taken afterwards. */
const KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ssh-rsa'];
/** The keys in the output of `ssh-keyscan` (`host type key`). */
export const scannedKeys = (text: string): string[] =>
	text
		.split('\n')
		.filter((l) => l && !l.startsWith('#'))
		.map((l) => l.trim().split(/\s+/).slice(1, 3))
		.filter(([type, key]) => key && KEY_TYPES.includes(type ?? ''))
		.sort(([a], [b]) => KEY_TYPES.indexOf(a ?? '') - KEY_TYPES.indexOf(b ?? ''))
		.map((parts) => parts.join(' '));

/** The line of `known_hosts`: the port is part of the name unless it is the usual one. */
export const knownHost = (o: Pick<RemoteLogin, 'host' | 'port' | 'hostKey'>): string =>
	`${o.port === 22 ? o.host : `[${o.host}]:${o.port}`} ${o.hostKey}\n`;

export function sshArgs(o: RemoteLogin, dir: string, command: string): string[] {
	const type = o.hostKey.split(' ', 1)[0] ?? '';
	const settings = {
		StrictHostKeyChecking: 'yes',
		UserKnownHostsFile: `${dir}/known_hosts`,
		GlobalKnownHostsFile: '/dev/null',
		HostKeyAlgorithms: type === 'ssh-rsa' ? 'rsa-sha2-512,rsa-sha2-256' : type,
		ConnectTimeout: '15',
		ServerAliveInterval: '30',
		ServerAliveCountMax: '6',
		NumberOfPasswordPrompts: '1',
		ClearAllForwardings: 'yes',
		ForwardAgent: 'no',
		ControlPath: 'none',
		...(o.login.kind === 'key'
			? {
					PreferredAuthentications: 'publickey',
					IdentitiesOnly: 'yes',
					IdentityFile: `${dir}/key`
				}
			: {
					PreferredAuthentications: 'password,keyboard-interactive',
					PubkeyAuthentication: 'no'
				})
	};
	return [
		'-F',
		'/dev/null',
		'-T',
		...Object.entries(settings).flatMap(([k, v]) => ['-o', `${k}=${v}`]),
		'-p',
		String(o.port),
		'-l',
		o.user,
		'--',
		o.host,
		command
	];
}

/** Why ssh itself gave up (it ends with 255); the codes are what the panel words. */
export function sshFailure(stderr: readonly string[]): AgentError {
	const said = stderr.filter((l) => !l.startsWith('Warning: Permanently added'));
	const text = said.join('\n');
	const last = said.at(-1) ?? 'ssh ended without a word';
	if (/Host key verification failed|HOST IDENTIFICATION HAS CHANGED|no hostkey alg/i.test(text))
		return new AgentError('conflict', 'the host key is not the confirmed one');
	if (
		/Permission denied|Too many authentication failures|incorrect passphrase|error in libcrypto|invalid format/i.test(
			text
		)
	)
		return new AgentError('forbidden', last);
	return new AgentError('unavailable', last);
}

/** Runs one command there with `script` as its input; the lines it writes go to `onLine`. */
async function onServer(
	o: RemoteLogin,
	run: { command: string; input: string; timeoutMs: number; onLine: (line: string) => void },
	ctx: Pick<OpContext, 'signal'>,
	onError?: (line: string) => void
): Promise<void> {
	const dir = `${RUN_DIR}/ssh-${randomBytes(6).toString('hex')}`;
	await mkdir(dir, { recursive: true, mode: 0o700 });
	try {
		const { login } = o;
		const write = (name: string, text: string) =>
			writeFile(`${dir}/${name}`, text, { mode: 0o600 });
		await write('known_hosts', knownHost(o));
		await write('secret', `${login.kind === 'key' ? login.passphrase : login.password}\n`);
		// a key pasted from another system: ssh refuses one with returns or without its last line end
		if (login.kind === 'key') await write('key', `${login.privateKey.replace(/\r/g, '').trim()}\n`);
		const errors: string[] = [];
		const code = await execLines('ssh', sshArgs(o, dir, run.command), {
			timeoutMs: run.timeoutMs,
			signal: ctx.signal,
			input: run.input,
			env: { SSH_ASKPASS: ASKPASS, SSH_ASKPASS_REQUIRE: 'force', ATC_SSH_SECRET: `${dir}/secret` },
			onLine: run.onLine,
			onError: (line) => {
				errors.push(line.trim());
				if (errors.length > 20) errors.shift();
				onError?.(line);
			}
		});
		if (ctx.signal.aborted) throw new AgentError('cancelled', 'ssh cancelled');
		if (code === 0) return;
		if (code === 255) throw sshFailure(errors);
		if (code === -1) throw new AgentError('timeout', 'the server did not end the command in time');
		throw new AgentError('exec_failed', errors.at(-1) ?? `the command ended with ${code}`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** What our own scripts say: a login shell may greet with lines of its own. */
const MARK = 'atc:';
const CHECK = `. /etc/os-release
echo "${MARK}os=$PRETTY_NAME"
if [ "$(id -u)" = 0 ]; then echo "${MARK}root=self"
elif sudo -n true </dev/null >/dev/null 2>&1; then echo "${MARK}root=sudo"
else echo "${MARK}root=none"; fi
# the installer writes the command \`atc\` last, once the new panel answers: a release that brings one
# and has not got it there was cut off in the middle, and the installer goes over it again
if [ -e /usr/local/sbin/atc ] || [ ! -e ${PROGRAM_DIR}/current/install/atc ]; then
echo "${MARK}installed=$(sed -n 's/^[[:space:]]*"version": "\\([^"]*\\)".*/\\1/p' ${PROGRAM_DIR}/current/package.json 2>/dev/null | head -n 1)"
fi
`;
const asRoot = (o: RemoteLogin): string => (o.user === 'root' ? '' : 'sudo -n ');
/** Every value has passed a pattern without a quote in it (shared/agent/ops/remote.ts). */
const quoted = (words: readonly string[]): string => words.map((w) => `'${w}'`).join(' ');

/** The installer ends by writing the key of the first account: that is no line for a stored log. */
export const withoutKeys = (line: string): string => line.replace(/[0-9a-f]{64}/g, '…');

defineOp('remote.hostKeys', async ({ host, port }) => {
	const { stdout } = await exec(
		'ssh-keyscan',
		['-T', '10', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', '--', host],
		{ timeoutMs: 40_000, okCodes: [0, 1] }
	);
	const keys = [];
	for (const key of scannedKeys(stdout)) {
		const said = await exec('ssh-keygen', ['-l', '-f', '-'], { input: `${key}\n` });
		keys.push({ key, fingerprint: said.stdout.split(' ')[1] ?? '' });
	}
	if (keys.length === 0) throw new AgentError('unavailable', `${host}:${port} shows no host key`);
	return { keys };
});

defineOp('remote.check', async (o, ctx) => {
	const said = new Map<string, string>();
	const onLine = (line: string): void => {
		if (!line.startsWith(MARK)) return;
		const [name = '', ...value] = line.slice(MARK.length).split('=');
		said.set(name, value.join('='));
	};
	await onServer(o, { command: 'sh -s', input: CHECK, timeoutMs: 60_000, onLine }, ctx);
	const root = said.get('root');
	return {
		os: said.get('os') ?? '',
		root: root === 'self' || root === 'sudo' ? root : ('none' as const),
		installed: said.get('installed') || null
	};
});

defineOp('remote.install', async (o, ctx) => {
	const words = ['--release', o.release, '--repo', o.repo, '--yes'];
	if (o.domain) words.push('--domain', o.domain, '--ssl');
	const say = (line: string) => ctx.emit('log', { line: withoutKeys(line) });
	await onServer(
		o,
		{
			command: `${asRoot(o)}bash -s -- ${quoted(words)}`,
			input: await readFile(INSTALLER, 'utf8'),
			timeoutMs: 45 * 60_000,
			onLine: say
		},
		ctx,
		say
	);
	return { ok: true as const };
});

const PAIR = '/usr/local/sbin/atc pair';
const paired = z.object({
	token: z.string(),
	url: z.string().nullable(),
	setupToken: z.string().nullable()
});
defineOp('remote.pair', async (o, ctx) => {
	let answer: z.infer<typeof paired> | null = null;
	const onLine = (line: string): void => {
		if (line.startsWith(MARK)) answer = paired.parse(JSON.parse(line.slice(MARK.length)));
	};
	const command = `${asRoot(o)}${PAIR} --json ${quoted([o.name])}`;
	await onServer(o, { command, input: '', timeoutMs: 60_000, onLine }, ctx);
	if (!answer) throw new AgentError('exec_failed', 'the panel there made no key');
	return answer;
});

defineOp('remote.unpair', async (o, ctx) => {
	const command = `${asRoot(o)}${PAIR} --remove ${quoted([o.name])}`;
	await onServer(o, { command, input: '', timeoutMs: 60_000, onLine: () => undefined }, ctx);
	return { ok: true as const };
});
