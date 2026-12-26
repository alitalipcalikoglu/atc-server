// What sshd says of its settings and what the panel's own file for it holds; who counts as an administrator.
import type { SshConfig, SshKey } from '../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { sshd } from './os/sshd.ts';
import { parsePasswd } from './passwd.ts';

export const SSHD_DROPIN = '/etc/ssh/sshd_config.d/10-atc.conf';

/** What sshd itself says; the rest of `SshConfig` is about the server's users. */
type SshdSettings = Omit<SshConfig, 'sudoUsersWithKeys' | 'rootHasKey' | 'admins'>;

/** sshd -T prints the legacy spelling `without-password`; the panel only knows `prohibit-password`. */
function normalizeRootLogin(value: string | undefined): string {
	if (!value || value === 'without-password') return 'prohibit-password';
	return value;
}

/**
 * `sshd -T`: the settings in force. sshd may listen on several ports (a `port` line each) or on ones
 * named only in ListenAddress, so the `listenaddress` lines decide. No port at all is an error: a
 * guessed 22 would guard or open the wrong one.
 */
export function parseSshdT(text: string): SshdSettings {
	const set: number[] = [];
	const listening: number[] = [];
	const map = new Map<string, string>();
	for (const line of text.split('\n')) {
		const i = line.indexOf(' ');
		if (i <= 0) continue;
		const key = line.slice(0, i);
		const value = line.slice(i + 1).trim();
		map.set(key, value);
		if (key === 'port') set.push(Number(value));
		else if (key === 'listenaddress') {
			const p = /:(\d+)(?:\s|$)/.exec(value)?.[1];
			if (p) listening.push(Number(p));
		}
	}
	const all = [...new Set(listening.length ? listening : set)].filter((p) => p > 0);
	const port = set.find((p) => all.includes(p)) ?? all[0];
	if (port === undefined) throw new AgentError('exec_failed', 'sshd -T names no port');
	return {
		port,
		ports: [port, ...all.filter((p) => p !== port)],
		permitRootLogin: normalizeRootLogin(map.get('permitrootlogin')),
		passwordAuthentication: map.get('passwordauthentication') !== 'no',
		pubkeyAuthentication: map.get('pubkeyauthentication') !== 'no'
	};
}

/** The drop-in sshd_config fragment for the chosen settings. */
export function sshdDropin(c: {
	port: number;
	permitRootLogin: string;
	passwordAuthentication: boolean;
}): string {
	return [
		'# Written by ATC Server; edit through the panel.',
		`Port ${c.port}`,
		`PermitRootLogin ${c.permitRootLogin}`,
		`PasswordAuthentication ${c.passwordAuthentication ? 'yes' : 'no'}`,
		`KbdInteractiveAuthentication ${c.passwordAuthentication ? 'yes' : 'no'}`,
		'PubkeyAuthentication yes',
		''
	].join('\n');
}

/** The settings of a fragment as sshd writes their names, for the ones the panel sets. */
const SET_HERE = ['port', 'permitrootlogin', 'passwordauthentication'] as const;

/**
 * Which wanted settings sshd does not use although the panel's fragment says so: for most of them the
 * first file that names one wins, and another file may be read before ours.
 */
export function ignoredSettings(
	want: { port: number; permitRootLogin: string; passwordAuthentication: boolean },
	got: SshdSettings
): (typeof SET_HERE)[number][] {
	return SET_HERE.filter((k) =>
		k === 'port'
			? !got.ports.includes(want.port)
			: k === 'permitrootlogin'
				? got.permitRootLogin !== want.permitRootLogin
				: got.passwordAuthentication !== want.passwordAuthentication
	);
}

/** The line of a sshd config file that names `key`, outside `Match` blocks; null when none does. */
export function settingLine(text: string, key: string): string | null {
	for (const line of text.split('\n')) {
		const name = /^\s*(\w+)/.exec(line)?.[1]?.toLowerCase();
		if (name === 'match') return null;
		if (name === key) return line.trim();
	}
	return null;
}

/**
 * Whether the password field of /etc/shadow takes a password: `!`, `*` and `!$6$…` are locked, an
 * empty one is refused by sshd.
 */
export function passwordUsable(shadow: string, user: string): boolean {
	const field = shadow
		.split('\n')
		.find((l) => l.startsWith(`${user}:`))
		?.split(':')[1];
	return !!field && /^[$_]|^[./0-9A-Za-z]{13}$/.test(field);
}

/** The groups whose members sudo lets run anything, as the distributions ship it. */
export const ADMIN_GROUPS: readonly string[] = ['sudo', 'admin', 'wheel'];

/** Members of the administrators' groups: the ones listed and the ones whose main group it is. */
export function adminNames(group: string, passwd: string): string[] {
	const names = new Set<string>(['root']);
	const gids = new Set<number>();
	for (const line of group.split('\n')) {
		const [g, , gid, members] = line.split(':');
		if (!ADMIN_GROUPS.includes(g ?? '')) continue;
		gids.add(Number(gid));
		for (const m of (members ?? '').split(',')) if (m) names.add(m);
	}
	const users = parsePasswd(passwd);
	for (const u of users) if (gids.has(u.gid)) names.add(u.name);
	// an account without a shell signs in but gets nowhere
	return [...names].filter((n) => {
		const u = users.find((x) => x.name === n);
		return u && !/(nologin|false)$/.test(u.shell);
	});
}

/** `ssh-keygen -lf` line: `256 SHA256:xxxx comment (ED25519)`. */
export function parseKeygenLine(line: string): SshKey | null {
	const m = /^(\d+)\s+(\S+)\s+(.*?)\s+\((\w[\w-]*)\)\s*$/.exec(line.trim());
	if (!m) return null;
	return {
		bits: Number(m[1]),
		fingerprint: m[2]!,
		comment: m[3] === 'no comment' ? '' : m[3]!,
		type: m[4]!
	};
}

export async function sshdConfig(): Promise<SshdSettings> {
	return parseSshdT((await sshd(['-T'])).stdout);
}
