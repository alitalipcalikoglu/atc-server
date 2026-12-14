// Root pty sessions. A session outlives the attach stream: when the browser's WebSocket drops (for example
// on a Caddy reload) the panel re-attaches within the grace period and gets the scrollback replayed.
import { spawn, type IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { defineOp, type OpContext } from './registry.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { log } from '../log.ts';

const SCROLLBACK_BYTES = 256 * 1024;
const DETACHED_TTL_MS = 10 * 60_000;
const MAX_SESSIONS = 20;

type Session = {
	id: string;
	pty: IPty;
	startedAt: string;
	cwd: string;
	scrollback: Buffer[];
	scrollbackBytes: number;
	exitCode: number | null;
	attach: ((data: Buffer) => void) | null;
	onExit: (() => void) | null;
	detachedAt: number | null;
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

function destroy(s: Session) {
	sessions.delete(s.id);
	if (s.exitCode === null) {
		try {
			s.pty.kill('SIGHUP');
		} catch {
			/* gone */
		}
	}
}

// Reap detached sessions.
setInterval(() => {
	const now = Date.now();
	for (const s of sessions.values())
		if (s.detachedAt !== null && now - s.detachedAt > DETACHED_TTL_MS) destroy(s);
}, 30_000).unref();

defineOp('terminal.open', ({ cols, rows, cwd }) => {
	if (sessions.size >= MAX_SESSIONS)
		throw new AgentError('conflict', `at most ${MAX_SESSIONS} terminal sessions`);
	const id = randomUUID();
	const dir = cwd ?? '/root';
	const pty = spawn('/bin/bash', ['--login'], {
		name: 'xterm-256color',
		cols,
		rows,
		cwd: dir,
		env: {
			TERM: 'xterm-256color',
			HOME: '/root',
			USER: 'root',
			LOGNAME: 'root',
			SHELL: '/bin/bash',
			PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
			LANG: 'C.UTF-8',
			ATC_TERMINAL: '1'
		}
	});
	const s: Session = {
		id,
		pty,
		startedAt: new Date().toISOString(),
		cwd: dir,
		scrollback: [],
		scrollbackBytes: 0,
		exitCode: null,
		attach: null,
		onExit: null,
		detachedAt: Date.now()
	};
	pty.onData((data) => {
		const buf = Buffer.from(data, 'utf8');
		s.scrollback.push(buf);
		s.scrollbackBytes += buf.length;
		trimScrollback(s);
		s.attach?.(buf);
	});
	pty.onExit(({ exitCode }) => {
		s.exitCode = exitCode;
		s.onExit?.();
		setTimeout(() => sessions.delete(id), 5000).unref();
	});
	sessions.set(id, s);
	log.info({ id, cols, rows, cwd: dir }, 'terminal opened');
	return Promise.resolve({ id });
});

defineOp('terminal.attach', ({ id }, ctx: OpContext) => {
	const s = get(id);
	return new Promise((resolve) => {
		const finish = () => {
			s.attach = null;
			s.onExit = null;
			s.detachedAt = Date.now();
			resolve({ exitCode: s.exitCode });
		};
		// replay, then live
		for (const chunk of s.scrollback) ctx.emit('log', { data: chunk.toString('base64') });
		if (s.exitCode !== null) return finish();
		s.attach = (buf) => ctx.emit('log', { data: buf.toString('base64') });
		s.onExit = finish;
		s.detachedAt = null;
		ctx.signal.addEventListener('abort', finish, { once: true });
	});
});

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
		sessions: [...sessions.values()].map((s) => ({
			id: s.id,
			startedAt: s.startedAt,
			attached: s.attach !== null,
			cwd: s.cwd
		}))
	})
);
