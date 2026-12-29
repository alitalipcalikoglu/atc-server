// Root pty sessions. A session outlives the attach stream: when the browser's WebSocket drops (for example
// on a Caddy reload) the panel re-attaches within the grace period and gets the scrollback replayed.
import { spawn, type IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { parsePasswd } from '../passwd.ts';
import { ROOT_ENV, setAndRun, writeAccountEnv } from '../account-env.ts';
import { defineOp, type OpContext } from './registry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { EXEC_MARK, endMarked } from '../marked.ts';
import { log } from '../log.ts';

const SCROLLBACK_BYTES = 256 * 1024;
const DETACHED_TTL_MS = 10 * 60_000;
const MAX_SESSIONS = 20;
const SHELL_RC = '/opt/atc-server/current/install/terminal-rc';
/**
 * Output the panel has not read yet; past it the pty is not read any more (the program writing to
 * it blocks, as on a slow serial line) until the panel caught up. A slow browser so holds the shell,
 * not the agent's memory.
 */
export const PTY_PAUSE_BYTES = 1024 * 1024;

type Session = {
	id: string;
	user: string;
	/** The panel account that opened it. */
	by: string | null;
	pty: IPty;
	startedAt: string;
	cwd: string;
	scrollback: Buffer[];
	scrollbackBytes: number;
	exitCode: number | null;
	/** A shell in a container: what it is found by after its client is gone. */
	mark: string | null;
	attach: ((data: Buffer) => void) | null;
	onExit: (() => void) | null;
	/** Ends the call that is attached now as "continued elsewhere"; null with nobody attached. */
	moveOn: (() => void) | null;
	detachedAt: number | null;
	/** Not read while the attached caller lags (PTY_PAUSE_BYTES). */
	paused: boolean;
};

const sessions = new Map<string, Session>();

function trimScrollback(s: Session) {
	while (s.scrollbackBytes > SCROLLBACK_BYTES && s.scrollback.length > 1) {
		const first = s.scrollback.shift()!;
		s.scrollbackBytes -= first.length;
	}
}

function get(id: string): Session {
	const s = sessions.get(id);
	if (!s) throw new AgentError('not_found', `terminal session ${id} not found`);
	return s;
}

/** How long a shell has to end on the hang-up before it is ended for good. */
const HANGUP_GRACE_MS = 3000;
function destroy(s: Session) {
	sessions.delete(s.id);
	if (s.exitCode === null) {
		try {
			s.pty.kill('SIGHUP');
		} catch {
			/* gone */
		}
		// A shell can let the hang-up pass (`trap '' HUP`), and one was seen to miss it under load
		// (2026-12-25): no list held it any more, so nothing ever ended it and it stayed until the
		// agent restarted. Only the shell itself is ended: what it left running on purpose stays.
		setTimeout(() => {
			if (s.exitCode !== null) return;
			try {
				s.pty.kill('SIGKILL');
			} catch {
				/* gone */
			}
		}, HANGUP_GRACE_MS).unref();
	}
	endInside(s);
}
/**
 * The shell of a container's terminal is no child of the agent: the hang-up ends the docker
 * client, and the shell went on inside the container, with what ran in it.
 * It is found by its mark and ended from the host.
 */
function endInside(s: Session): void {
	if (!s.mark) return;
	const mark = s.mark;
	s.mark = null;
	void endMarked(EXEC_MARK, mark, { skip: s.pty.pid ? [s.pty.pid] : [] }).catch(() => undefined);
}

// Reap detached sessions.
setInterval(() => {
	const now = Date.now();
	for (const s of sessions.values())
		if (s.detachedAt !== null && now - s.detachedAt > DETACHED_TTL_MS) destroy(s);
}, 30_000).unref();

/** The pty's program: a host login shell for `account`, or a shell inside `container`. */
export function shellCommand(
	account: { shell: string; uid: number },
	container: string | undefined,
	ownPath = false,
	/** For a shell in a container: the mark it is found by from the host (marked.ts). */
	mark?: string
): { file: string; args: string[]; shell: string } {
	if (container)
		return {
			file: '/usr/bin/docker',
			args: [
				'exec',
				'-it',
				...(mark ? ['-e', `${EXEC_MARK}=${mark}`] : []),
				container,
				'sh',
				'-c',
				'command -v bash >/dev/null 2>&1 && exec bash || exec sh'
			],
			shell: 'sh'
		};
	// a login shell may set PATH anew, so one with its own folders starts through the panel's file
	if (ownPath) return { file: '/bin/bash', args: ['--rcfile', SHELL_RC], shell: '/bin/bash' };
	const shell =
		account.shell && !account.shell.endsWith('nologin') && !account.shell.endsWith('/false')
			? account.shell
			: '/bin/bash';
	return { file: shell, args: ['-l'], shell };
}

/**
 * The program started as another account. node-pty only sets the uid and the gid: the shell kept
 * root's other groups (before: `groups=1000(app),0(root)`) and had none of its own. setpriv takes
 * the account's groups from the group file, as a login would.
 */
export function asAccount(
	program: { file: string; args: string[] },
	account: { name: string; gid: number },
	/** The shell's variables (account-env.ts): setpriv is root and gets none of them. */
	envFile?: string
): { file: string; args: string[] } {
	return {
		file: '/usr/bin/setpriv',
		args: [
			`--reuid=${account.name}`,
			`--regid=${account.gid}`,
			'--init-groups',
			'--',
			...(envFile === undefined
				? [program.file, ...program.args]
				: setAndRun(envFile, program.file, program.args))
		]
	};
}

/** How long the file of a shell's variables stays: the shell reads it as it starts. */
const ENV_FILE_MS = 60_000;

defineOp('terminal.open', async ({ cols, rows, cwd, user, container, env, path, by }) => {
	if (sessions.size >= MAX_SESSIONS)
		throw new AgentError('conflict', `at most ${MAX_SESSIONS} terminal sessions`);
	const name = user ?? 'root';
	// the shell runs as the chosen account: its uid/gid, home and login shell from passwd
	const account = parsePasswd(await readFile('/etc/passwd', 'utf8')).find((u) => u.name === name);
	if (!account) throw new AgentError('not_found', `user ${name} not found`);
	const mark = container ? randomUUID() : null;
	const program = shellCommand(account, container, Boolean(path?.length), mark ?? undefined);
	const shell = program.shell;
	const id = randomUUID();
	const dir = container ? '/' : (cwd ?? account.home);
	const own: Record<string, string> = {
		...(container ? {} : env),
		...(path?.length ? { ATC_SHELL_PATH: path.join(':') } : {}),
		TERM: 'xterm-256color',
		HOME: account.home,
		USER: name,
		LOGNAME: name,
		SHELL: shell,
		PATH:
			account.uid === 0
				? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
				: '/usr/local/bin:/usr/bin:/bin',
		LANG: 'C.UTF-8',
		ATC_TERMINAL: '1'
	};
	// only a root agent can switch accounts; the tests run it as a plain user
	const switches = process.getuid?.() === 0 && account.uid !== 0 && !container;
	const envFile = switches ? await writeAccountEnv(account.uid, own) : undefined;
	const forget = () => void (envFile && rm(envFile, { force: true }).catch(() => undefined));
	const started = switches ? asAccount(program, account, envFile) : program;
	let pty: IPty;
	try {
		pty = spawn(started.file, started.args, {
			name: 'xterm-256color',
			cols,
			rows,
			cwd: dir,
			env: switches ? { ...ROOT_ENV } : own
		});
	} catch (err) {
		forget();
		throw err;
	}
	if (envFile) setTimeout(forget, ENV_FILE_MS).unref();
	const s: Session = {
		id,
		user: container ? `docker:${container}` : name,
		by: by ?? null,
		pty,
		startedAt: new Date().toISOString(),
		cwd: dir,
		scrollback: [],
		scrollbackBytes: 0,
		exitCode: null,
		mark,
		attach: null,
		onExit: null,
		moveOn: null,
		detachedAt: Date.now(),
		paused: false
	};
	pty.onData((data) => {
		const buf = Buffer.from(data, 'utf8');
		s.scrollback.push(buf);
		s.scrollbackBytes += buf.length;
		trimScrollback(s);
		s.attach?.(buf);
	});
	pty.onExit(({ exitCode }) => {
		forget();
		s.exitCode = exitCode;
		// the client is gone (its page closed, the agent told it to): so is what it ran inside
		endInside(s);
		s.onExit?.();
		setTimeout(() => sessions.delete(id), 5000).unref();
	});
	sessions.set(id, s);
	log.info({ id, cols, rows, cwd: dir, user: name }, 'terminal opened');
	return { id };
});

defineOp('terminal.attach', ({ id }, ctx: OpContext) => {
	const s = get(id);
	return new Promise((resolve) => {
		const go = () => {
			if (!s.paused) return;
			s.paused = false;
			if (s.exitCode === null) s.pty.resume();
		};
		// A second tab on the same shell: the call of the first ends as "continued elsewhere" and
		// this one takes the shell over. The first used to end later (its tab was closed, its
		// connection dropped) and emptied the fields that by then belonged to this call: the output
		// stopped here, the shell counted as left and was closed ten minutes later.
		s.moveOn?.();
		/** This call still holds the shell. */
		let mine = true;
		const leave = (): boolean => {
			if (!mine) return false;
			mine = false;
			ctx.signal.removeEventListener('abort', finish);
			s.attach = null;
			s.onExit = null;
			s.moveOn = null;
			return true;
		};
		function finish(): void {
			if (!leave()) return;
			s.detachedAt = Date.now();
			// a detached shell keeps its scrollback going
			go();
			resolve({ exitCode: s.exitCode });
		}
		// replay, then live
		for (const chunk of s.scrollback) ctx.emit('log', { data: chunk.toString('base64') });
		if (s.exitCode !== null) return finish();
		s.attach = (buf) => {
			ctx.emit('log', { data: buf.toString('base64') });
			if (s.paused || !ctx.backlog || !ctx.onDrain || ctx.backlog() <= PTY_PAUSE_BYTES) return;
			s.paused = true;
			s.pty.pause();
			ctx.onDrain(() => {
				if (mine) go();
			});
		};
		s.onExit = finish;
		s.moveOn = () => {
			if (!leave()) return;
			// what this caller held back is the business of the next one
			go();
			resolve({ exitCode: null, moved: true });
		};
		s.detachedAt = null;
		ctx.signal.addEventListener('abort', finish, { once: true });
	});
});

/** How many terminals are open, watched or not. */
export const terminalCount = (): number => sessions.size;
/** Test hook: whether the session's pty is held back for a lagging reader. */
export const terminalPaused = (id: string): boolean => sessions.get(id)?.paused ?? false;

defineOp('terminal.input', ({ id, data }) => {
	const s = get(id);
	if (s.exitCode !== null) throw new AgentError('conflict', 'terminal has exited');
	s.pty.write(Buffer.from(data, 'base64').toString('utf8'));
	return Promise.resolve({ ok: true as const });
});

defineOp('terminal.resize', ({ id, cols, rows }) => {
	get(id).pty.resize(cols, rows);
	return Promise.resolve({ ok: true as const });
});

defineOp('terminal.close', ({ id }) => {
	destroy(get(id));
	return Promise.resolve({ ok: true as const });
});

defineOp('terminal.list', () =>
	Promise.resolve({
		// a shell that has exited lingers a few seconds for its exit frame; it is no longer a session
		sessions: [...sessions.values()]
			.filter((s) => s.exitCode === null)
			.map((s) => ({
				id: s.id,
				startedAt: s.startedAt,
				attached: s.attach !== null,
				cwd: s.cwd,
				user: s.user,
				by: s.by
			}))
	})
);
