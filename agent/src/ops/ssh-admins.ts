// Which administrators SSH really lets in. A key or a password is not enough: an account can be
// past its day, shut out by a list of sshd, or have a key file sshd does not take. The guards that
// keep somebody able to sign in count on what is said here, so whoever could not is not counted.
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { SshAdmin } from '../../../src/lib/shared/ssh-access.ts';
import { log } from '../log.ts';
import { sshd } from '../os/sshd.ts';
import { parsePasswd } from '../passwd.ts';
import { adminNames, passwordUsable } from '../sshd-settings.ts';

const DAY_MS = 24 * 60 * 60_000;
/** A field of /etc/shadow that holds a number of days; null when it is not set. */
const days = (field: string | undefined): number | null =>
	field === undefined || field === '' || Number(field) < 0 ? null : Number(field);

/**
 * What /etc/shadow says of an account today, as `pam_unix` reads it. `shut`: nobody signs in, with
 * a key neither. `mustChange`: signing in asks for the current password first.
 */
export function shadowState(
	shadow: string,
	user: string,
	now = Date.now()
): { shut: boolean; mustChange: boolean; locked: boolean } {
	const f = shadow
		.split('\n')
		.find((l) => l.startsWith(`${user}:`))
		?.split(':');
	if (!f) return { shut: false, mustChange: false, locked: false };
	const today = Math.floor(now / DAY_MS);
	const [changed, max, inactive, expires] = [days(f[2]), days(f[4]), days(f[6]), days(f[7])];
	const age = changed === null ? 0 : today - changed;
	const tooOld = max !== null && age > max;
	return {
		shut:
			(expires !== null && today >= expires) ||
			(changed !== 0 && tooOld && inactive !== null && age > max + inactive),
		mustChange: changed === 0 || tooOld,
		locked: f[1]?.startsWith('!') ?? false
	};
}

/** A name against one pattern of sshd: `*` and `?`. */
function matches(pattern: string, name: string): boolean {
	const plain = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^${plain.replaceAll('*', '.*').replaceAll('?', '.')}$`).test(name);
}

/** The lines of `sshd -T -C user=…`, by their names. */
export type SshdLines = ReadonlyMap<string, readonly string[]>;
export function sshdLines(text: string): SshdLines {
	const out = new Map<string, string[]>();
	for (const line of text.split('\n')) {
		const [key, ...values] = line.trim().split(/\s+/);
		if (key) out.set(key, [...(out.get(key) ?? []), ...values]);
	}
	return out;
}

/**
 * Whether the lists of sshd let the account in from anywhere at all. A pattern with a host is
 * counted by its name: from that host the account gets in, and is refused only there.
 */
export function listed(lines: SshdLines, user: string, groups: readonly string[]): boolean {
	const values = (key: string) => lines.get(key) ?? [];
	const some = (patterns: readonly string[], names: readonly string[]): boolean => {
		const hit = (p: string) => names.some((n) => matches(p, n));
		return (
			patterns.some((p) => !p.startsWith('!') && hit(p)) &&
			!patterns.some((p) => p.startsWith('!') && hit(p.slice(1)))
		);
	};
	const byName = (key: string) => values(key).map((p) => p.replace(/(?<=.)@.*$/, ''));
	if (
		some(
			values('denyusers').filter((p) => !p.includes('@')),
			[user]
		)
	)
		return false;
	if (some(values('denygroups'), groups)) return false;
	if (values('allowusers').length > 0 && !some(byName('allowusers'), [user])) return false;
	return values('allowgroups').length === 0 || some(values('allowgroups'), groups);
}

/** What the settings for this account leave of its key and its password. */
export function waysIn(
	lines: SshdLines,
	has: { key: boolean; password: boolean }
): { key: boolean; password: boolean } {
	const off = (key: string) => lines.get(key)?.[0] === 'no';
	const files = lines.get('authorizedkeysfile');
	const key =
		has.key &&
		!off('pubkeyauthentication') &&
		// the panel reads and writes this one; a server that keeps the keys elsewhere is not asked
		(files === undefined || files.some((f) => /(^|\/)\.ssh\/authorized_keys$/.test(f)));
	const password = has.password && !off('passwordauthentication');
	// each entry is one way in, with all of its methods
	const ways = (lines.get('authenticationmethods') ?? ['any'])
		.filter((w) => w !== 'any')
		.map((w) => w.split(',').map((m) => m.split(':')[0]!));
	if (ways.length === 0) return { key, password };
	const open = ways.filter((methods) =>
		methods.every((m) =>
			m === 'publickey' ? key : ['password', 'keyboard-interactive'].includes(m) && password
		)
	);
	return {
		key: open.some((methods) => methods.includes('publickey')),
		password: open.some((methods) => !methods.includes('publickey'))
	};
}

/**
 * Whether sshd takes the key file: with `StrictModes` not when somebody else may write to it, or to
 * a folder between it and the home folder.
 */
export async function keysTaken(home: string, uid: number): Promise<boolean> {
	const own = async (path: string): Promise<boolean> => {
		const st = await stat(path);
		return (st.uid === 0 || st.uid === uid) && (st.mode & 0o022) === 0;
	};
	try {
		const [top, file] = await Promise.all([
			realpath(home),
			realpath(`${home}/.ssh/authorized_keys`)
		]);
		for (let at = file; ; at = dirname(at)) {
			if (!(await own(at))) return false;
			if (at === top || at === '/') return true;
		}
	} catch {
		return false;
	}
}

/** The settings for one account: a `Match` block can give it others than the rest have. */
const settingsFor = async (user: string): Promise<SshdLines> => {
	// addresses of the block for documentation: no `Match Address` of a server is about them
	const who = `user=${user},host=192.0.2.1,addr=192.0.2.1,laddr=192.0.2.2,lport=22`;
	return sshdLines((await sshd(['-T', '-C', who])).stdout);
};

const groupsOf = (group: string, user: { name: string; gid: number }): string[] =>
	group.split('\n').flatMap((line) => {
		const [name, , gid, members = ''] = line.split(':');
		return name && (Number(gid) === user.gid || members.split(',').includes(user.name))
			? [name]
			: [];
	});

/** root and every administrator with a login shell, with what each could sign in with today. */
export async function sshAdmins(hasKey: (user: string) => Promise<boolean>): Promise<SshAdmin[]> {
	const [group, passwd, shadow] = await Promise.all([
		readFile('/etc/group', 'utf8'),
		readFile('/etc/passwd', 'utf8'),
		readFile('/etc/shadow', 'utf8').catch(() => '')
	]);
	const users = parsePasswd(passwd);
	return Promise.all(
		adminNames(group, passwd).map(async (name): Promise<SshAdmin> => {
			const none = { name, key: false, password: false };
			const user = users.find((u) => u.name === name);
			const state = shadowState(shadow, name);
			if (!user || state.shut) return none;
			const lines = await settingsFor(name).catch((err: unknown): SshdLines => {
				log.warn({ err, user: name }, 'sshd did not say its settings for this account');
				return new Map();
			});
			const pam = lines.get('usepam')?.[0] !== 'no';
			// without PAM sshd itself refuses an account with a locked password
			if (!listed(lines, name, groupsOf(group, user)) || (!pam && state.locked)) return none;
			const password = passwordUsable(shadow, name);
			const strict = lines.get('strictmodes')?.[0] !== 'no';
			const key =
				(await hasKey(name)) &&
				(!strict || (await keysTaken(user.home, user.uid))) &&
				(!state.mustChange || password);
			return { name, ...waysIn(lines, { key, password }) };
		})
	);
}
