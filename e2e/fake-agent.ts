// TEST ONLY: a stand-in for the root agent on the E2E socket. It speaks the NDJSON protocol for the
// terminal ops (a shell that echoes `echo` lines) so the WebSocket bridge in server/index.mjs can be
// exercised end to end without a pty, and for the fs.* ops over an in-memory tree (e2e/fake-fs.ts).
// Every other op answers unknown_op.
import { createServer, type Server, type Socket } from 'node:net';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATA_DIR } from './auth';
import { FsFail, handleFs } from './fake-fs';

export const SOCKET_PATH = resolve(DATA_DIR, 'agent.sock');
const PROMPT = 'fake$ ';

type Session = {
	id: string;
	startedAt: string;
	cwd: string;
	scrollback: string;
	line: string;
	emit: ((chunk: string) => void) | null;
	exit: ((code: number) => void) | null;
};
const sessions = new Map<Session['id'], Session>();
let counter = 0;

function output(s: Session, text: string): void {
	s.scrollback += text;
	s.emit?.(text);
}

function input(s: Session, text: string): void {
	for (const ch of text) {
		if (ch === '\r') {
			output(s, '\r\n');
			const cmd = s.line.trim();
			s.line = '';
			if (cmd.startsWith('echo ')) output(s, cmd.slice(5) + '\r\n');
			else if (cmd === 'exit') return s.exit?.(0);
			else if (cmd) output(s, `fake: ${cmd}: command not found\r\n`);
			output(s, PROMPT);
		} else if (ch === '\u007f') {
			if (s.line) {
				s.line = s.line.slice(0, -1);
				output(s, '\b \b');
			}
		} else {
			s.line += ch;
			output(s, ch);
		}
	}
}

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

function handle(sock: Socket, frame: { id: string; op: string; params: Record<string, unknown> }) {
	const send = (o: Record<string, unknown>) =>
		sock.writable && sock.write(JSON.stringify(o) + '\n');
	const ok = (result: unknown) => send({ id: frame.id, ok: true, result });
	const fail = (code: string, message: string) =>
		send({ id: frame.id, ok: false, error: { code, message } });
	const p = frame.params;
	const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
	switch (frame.op) {
		case 'agent.ping':
			return ok({ pong: true, version: 'fake', uptimeMs: 1 });
		case 'terminal.open': {
			const id = `fake-${++counter}`;
			const s: Session = {
				id,
				startedAt: new Date().toISOString(),
				cwd: str(p.cwd) || '/root',
				scrollback: '',
				line: '',
				emit: null,
				exit: null
			};
			sessions.set(id, s);
			output(s, `fake shell ${id} (${str(p.cols)}x${str(p.rows)})\r\n${PROMPT}`);
			return ok({ id });
		}
		case 'terminal.attach': {
			const s = sessions.get(String(p.id));
			if (!s) return fail('not_found', 'no such session');
			send({ id: frame.id, event: 'log', data: { data: b64(s.scrollback) } });
			s.emit = (chunk) => send({ id: frame.id, event: 'log', data: { data: b64(chunk) } });
			s.exit = (code) => {
				sessions.delete(s.id);
				ok({ exitCode: code });
			};
			sock.once('close', () => {
				if (s.emit) s.emit = null;
			});
			return;
		}
		case 'terminal.input': {
			const s = sessions.get(String(p.id));
			if (!s) return fail('not_found', 'no such session');
			input(s, Buffer.from(String(p.data), 'base64').toString('utf8'));
			return ok({ ok: true });
		}
		case 'terminal.resize':
			return sessions.has(String(p.id)) ? ok({ ok: true }) : fail('not_found', 'no such session');
		case 'terminal.close': {
			const s = sessions.get(String(p.id));
			if (!s) return fail('not_found', 'no such session');
			s.exit?.(0);
			sessions.delete(s.id);
			return ok({ ok: true });
		}
		case 'terminal.list':
			return ok({
				sessions: [...sessions.values()].map((s) => ({
					id: s.id,
					startedAt: s.startedAt,
					attached: s.emit !== null,
					cwd: s.cwd
				}))
			});
		default:
			if (frame.op.startsWith('fs.')) {
				try {
					return ok(handleFs(frame.op, p, (event, data) => send({ id: frame.id, event, data })));
				} catch (e) {
					if (e instanceof FsFail) return fail(e.code, e.message);
					throw e;
				}
			}
			return fail('unknown_op', `unknown op ${frame.op}`);
	}
}

const clients = new Set<Socket>();

/** Closes the listener and every connection (the panel keeps one open, so plain close() would hang). */
export function stopFakeAgent(server: Server): Promise<void> {
	for (const c of clients) c.destroy();
	clients.clear();
	return new Promise((res) => server.close(() => res()));
}

export function startFakeAgent(): Promise<Server> {
	rmSync(SOCKET_PATH, { force: true });
	const server = createServer((sock) => {
		clients.add(sock);
		sock.once('close', () => clients.delete(sock));
		let buf = '';
		sock.setEncoding('utf8');
		sock.on('data', (chunk: string) => {
			buf += chunk;
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				if (line.trim()) handle(sock, JSON.parse(line) as Parameters<typeof handle>[1]);
			}
		});
		sock.on('error', () => undefined);
	});
	return new Promise((res, rej) => {
		server.once('error', rej);
		server.listen(SOCKET_PATH, () => res(server));
	});
}
