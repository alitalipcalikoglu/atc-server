// The variables of a program that runs as an account while programs of root start it.
// before: a deploy step and an application's terminal were started as
// `systemd-run … ionice … choom … setpriv … <command>` with the application's variables in the
// environment of the whole chain. The dynamic loader obeys `LD_PRELOAD` and its kin in every
// program, so a variable of the application made root load a library that the application's account
// had written. The chain now runs with ROOT_ENV; the variables wait in a file that only root and the
// account read, and the last step, the account's already, puts them in place and becomes the command.
// They never are arguments: those are readable by every account of the server.
import { constants } from 'node:fs';
import { chmod, mkdir, open, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';

/** On a memory disk: nothing of it reaches a real one, a restart of the server empties it. */
export const ENV_DIR = '/run/atc-server/env';

/** Where root looks for programs. */
export const ROOT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
/** What the programs of root in front of the account's own get: nothing of the application. */
export const ROOT_ENV: Readonly<Record<string, string>> = {
	PATH: ROOT_PATH
};

/**
 * Replaces its environment by the pairs of the file (`NAME=value`, each ended by a NUL, as
 * /proc/<pid>/environ has them) and becomes the command. perl-base is part of every Debian and
 * Ubuntu. It leaves the signals as they were (a program started by node's own `process.execve` has
 * SIGPIPE and SIGXFSZ ignored) and looks the command up in the new PATH, as a direct start does.
 */
const SET_AND_RUN = [
	'my $file = shift @ARGV;',
	'open(my $in, "<", $file) or do { print STDERR "the variables of the command cannot be read: $!\\n"; exit 126 };',
	'local $/; my $all = <$in>; close $in;',
	'%ENV = ();',
	'for my $pair (split /\\0/, $all) { my $at = index($pair, "="); $ENV{substr($pair, 0, $at)} = substr($pair, $at + 1) if $at > 0 }',
	'exec { $ARGV[0] } @ARGV;',
	'print STDERR "$ARGV[0]: $!\\n"; exit 127;'
].join(' ');

/** `cmd` with the variables of `file`, to be put behind the step that changes the account. */
export const setAndRun = (file: string, cmd: string, args: readonly string[]): string[] => [
	'/usr/bin/perl',
	'-e',
	SET_AND_RUN,
	'--',
	file,
	cmd,
	...args
];

/** Writes the variables for the account `uid`; the caller removes the file when the command ran. */
export async function writeAccountEnv(
	uid: number,
	env: Readonly<Record<string, string>>,
	dir = ENV_DIR
): Promise<string> {
	let text = '';
	for (const [name, value] of Object.entries(env)) {
		// neither can be in an environment; a NUL would begin a variable of its own in the file
		if (!name || /[=\0]/.test(name) || value.includes('\0'))
			throw new AgentError('bad_request', 'a variable has a name or a value that cannot be set');
		text += `${name}=${value}\0`;
	}
	await mkdir(dir, { recursive: true, mode: 0o711 });
	// others pass through to their own file, nobody but root sees the names or adds one
	await chmod(dir, 0o711);
	const path = `${dir}/${randomUUID()}`;
	const file = await open(
		path,
		constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
		0o600
	);
	try {
		await file.writeFile(text);
		await file.chown(uid, -1);
		await file.chmod(0o400);
	} catch (err) {
		await rm(path, { force: true });
		throw err;
	} finally {
		await file.close();
	}
	return path;
}

/** Files of an agent that ended before its commands did: whatever was to read them has. */
export async function clearAccountEnvs(dir = ENV_DIR): Promise<void> {
	for (const name of await readdir(dir).catch(() => [] as string[]))
		await rm(`${dir}/${name}`, { force: true, recursive: true }).catch(() => undefined);
}
