// TEST ONLY: a stand-in for the root agent on the E2E socket. It speaks the NDJSON protocol for the
// terminal ops (a shell that echoes `echo` lines) so the WebSocket bridge in server/index.mjs can be
// exercised end to end without a pty, for the fs.* ops over an in-memory tree (e2e/fake-fs.ts), for
// the caddy / panel ops behind the sites page, and for jobs (fake-jobs.ts), processes, tasks, remote disks
// and mail (fake-apps.ts, fake-host.ts, fake-mail.ts). What is not here is answered in the panel's
// process (src/lib/server/agent/stand-ins.ts), or is unknown_op.
import { createServer, type Server, type Socket } from 'node:net';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATA_DIR } from './auth';
import { FsFail } from './fake-fs';
import { answerOp } from './fake-ops';
import { ops } from '../src/lib/shared/agent/ops';
import { CADDY_FILTER } from '../src/lib/shared/caddy-filter';

export const SOCKET_PATH = resolve(DATA_DIR, 'agent.sock');
/** A test that needs Caddy down creates this file (the agent runs in another process). */
export const CADDY_DOWN_FILE = resolve(DATA_DIR, 'caddy-down');
const PROMPT = 'fake$ ';

type Session = {
	id: string;
	user: string;
	by: string | null;
	startedAt: string;
	cwd: string;
	scrollback: string;
	line: string;
	emit: ((chunk: string) => void) | null;
	exit: ((code: number) => void) | null;
	moveOn: (() => void) | null;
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
			else if (cmd === 'orange') output(s, '\x1b[38;2;255;100;0mturuncu\x1b[0m\r\n');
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

/** A certificate that ends `days` from now, so the sites page can show valid and overdue states. */
const fakeCert = (domain: string, days: number, age = 30) => ({
	id: `fake/${domain}`,
	domain,
	issuer: 'Fake CA',
	sans: [domain],
	notBefore: new Date(Date.now() - age * 86_400_000).toISOString(),
	notAfter: new Date(Date.now() + days * 86_400_000).toISOString(),
	path: `/fake/certs/${domain}.crt`
});

/** Per Playwright project (they share this agent): valid, nearly expired and two nobody uses. */
/** The version of the panel's own Caddy build, once a test installed it. */
let caddyFilter: string | null = null;
const fakeCerts = new Map(
	['desktop', 'phone']
		.flatMap((project) => [
			fakeCert(`secure-${project}.example.test`, 60),
			fakeCert(`expiring-${project}.example.test`, 3),
			fakeCert(`owned-${project}.example.test`, 60),
			fakeCert(`gone-${project}.example.test`, 40),
			fakeCert(`old-${project}.example.test`, -5, 95)
		])
		.map((c) => [c.id, c])
);

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

function handle(sock: Socket, frame: { id: string; op: string; params: Record<string, unknown> }) {
	const send = (o: Record<string, unknown>) =>
		sock.writable && sock.write(JSON.stringify(o) + '\n');
	const fail = (code: string, message: string) =>
		send({ id: frame.id, ok: false, error: { code, message } });
	// held to the agent's own table, both ways: a call the real agent refuses, or an answer of
	// another shape, passed here and failed on a server
	const table = (ops as Partial<Record<string, (typeof ops)[keyof typeof ops]>>)[frame.op];
	const asked = table?.params.safeParse(frame.params);
	if (asked && !asked.success)
		return fail('bad_request', `invalid params for ${frame.op}: ${asked.error.message}`);
	const ok = (result: unknown) => {
		const said = table?.result.safeParse(result);
		if (said && !said.success)
			return fail(
				'internal',
				`the stand-in's ${frame.op} is not the agent's: ${said.error.message}`
			);
		return send({ id: frame.id, ok: true, result });
	};
	const p = frame.params;
	const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
	switch (frame.op) {
		case 'agent.ping':
			return ok({
				version: 'fake',
				protocol: 1,
				pid: process.pid,
				uptimeSec: 3600,
				usage: {
					rssBytes: 48_000_000,
					heapUsedBytes: 21_000_000,
					uptimeSec: 3600,
					loopDelayP99Ms: 21.5,
					loopDelayMaxMs: 34
				}
			});
		case 'system.unitRestarts':
			return ok({
				boot: 'fake-boot',
				units: (p.units as string[]).map((unit) => ({ unit, restarts: 0, reason: null, at: null }))
			});
		case 'terminal.open': {
			const id = `fake-${++counter}`;
			const container = str(p.container);
			const user = container ? `docker:${container}` : str(p.user) || 'root';
			const s: Session = {
				id,
				user,
				by: str(p.by) || null,
				startedAt: new Date().toISOString(),
				cwd: container ? '/' : str(p.cwd) || (user === 'root' ? '/root' : `/home/${user}`),
				scrollback: '',
				line: '',
				emit: null,
				exit: null,
				moveOn: null
			};
			sessions.set(id, s);
			output(
				s,
				`fake shell ${id} (${str(p.cols)}x${str(p.rows)}) ${container ? `in ${container}` : `as ${user}`}${str(p.cwd) ? ` at ${str(p.cwd)}` : ''}\r\n${PROMPT}`
			);
			return ok({ id });
		}
		case 'terminal.attach': {
			const s = sessions.get(String(p.id));
			if (!s) return fail('not_found', 'no such session');
			// a second caller takes the shell over, as the real agent does
			s.moveOn?.();
			send({ id: frame.id, event: 'log', data: { data: b64(s.scrollback) } });
			const emit = (chunk: string) =>
				send({ id: frame.id, event: 'log', data: { data: b64(chunk) } });
			s.emit = emit;
			s.exit = (code) => {
				sessions.delete(s.id);
				ok({ exitCode: code });
			};
			s.moveOn = () => {
				s.emit = s.exit = s.moveOn = null;
				ok({ exitCode: null, moved: true });
			};
			sock.once('close', () => {
				if (s.emit === emit) s.emit = s.exit = s.moveOn = null;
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
					cwd: s.cwd,
					user: s.user,
					by: s.by
				}))
			});
		case 'caddy.status':
			return ok({ running: !existsSync(CADDY_DOWN_FILE), version: 'v2.fake', configLoaded: true });
		case 'caddy.certs':
			return ok({ certs: [...fakeCerts.values()] });
		case 'caddy.cert.renew': {
			const name = str(p.domain);
			send({
				id: frame.id,
				event: 'log',
				data: { line: `Asking for a new certificate of ${name}` }
			});
			if (name.startsWith('refused-'))
				return fail('exec_failed', 'no new certificate: rateLimited');
			const cert = fakeCert(name, 90, 0);
			fakeCerts.set(cert.id, cert);
			return ok({ ok: true, notAfter: cert.notAfter });
		}
		case 'caddy.cert.remove':
			fakeCerts.delete(str(p.id));
			return ok({ ok: true });
		case 'caddy.config.load': {
			// as Caddy: what is not a configuration of its apps is refused, not loaded
			const whole = p.config as { apps?: unknown } | undefined;
			if (p.staged === undefined && (typeof whole?.apps !== 'object' || whole.apps === null))
				return fail('exec_failed', 'caddy refused the configuration: no apps');
			return ok({ ok: true, warnings: [] });
		}
		case 'caddy.access.read': {
			const visit = (uri: string, status: number, ip: string) => ({
				at: Date.now() - 60_000,
				ip,
				method: 'GET',
				host: 'shop.example.com',
				uri,
				status,
				size: 5120,
				ms: 12.4,
				agent: 'Mozilla/5.0',
				referer: 'https://example.com/',
				findings: uri.includes('UNION')
					? [{ rule: 942100, text: 'SQL Injection Attack Detected via libinjection' }]
					: [],
				blocked: uri.includes('UNION')
			});
			const all = [
				visit('/', 200, '203.0.113.7'),
				visit('/old-page', 404, '203.0.113.9'),
				visit('/checkout', 502, '203.0.113.7'),
				visit('/?id=1%20UNION%20SELECT', 403, '203.0.113.66')
			];
			const q = str(p.q);
			return ok({
				rows: all.filter(
					(v) =>
						(!p.found || v.findings.length > 0) &&
						(!p.status || String(v.status)[0] === p.status) &&
						(!q || `${v.ip} ${v.uri}`.includes(q))
				),
				cut: false
			});
		}
		case 'caddy.filter.status':
			return ok({ active: caddyFilter, broken: null });
		case 'caddy.filter.install':
			send({ id: frame.id, event: 'log', data: { line: 'Caddy is ready' } });
			caddyFilter = CADDY_FILTER.version;
			return ok({ ok: true, version: caddyFilter });
		case 'caddy.filter.remove':
			caddyFilter = null;
			return ok({ ok: true });
		case 'caddy.access.clear':
			return ok({ ok: true });
		case 'caddy.certs.sync':
			return ok({ ok: true, dir: '/etc/caddy/atc-certs' });
		case 'caddy.certs.prune':
			return ok({ ok: true, removed: 0 });
		case 'caddy.config.part':
			return ok({ ok: true });
		case 'caddy.authority':
			return ok({ pem: '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n' });
		case 'panel.config.set':
			return ok({
				ok: true,
				origin: `${p.tls ? 'https' : 'http'}://${p.domain ? str(p.domain) : '127.0.0.1'}`
			});
		case 'panel.restart':
			return ok({ ok: true });
		case 'fs.strayLinks':
			return ok({ links: [] });
		case 'apps.secure':
			return ok({ ok: true });
		case 'logs.usage':
			return ok({
				appsBytes: 3 * 1024 * 1024,
				dockerBytes: 2 * 1024 * 1024,
				journalBytes: 48 * 1024 * 1024
			});
		case 'logs.configure':
			return ok({ ok: true });
		case 'logs.trimApps':
			return ok({ rotated: 0 });
		case 'logs.trimDocker':
			return ok({ truncated: 0 });
		case 'logs.clear':
			return ok({ ok: true, freedBytes: 1024 * 1024 });
		case 'pm2.follow': {
			let n = 0;
			const tick = setInterval(
				() =>
					send({
						id: frame.id,
						event: 'log',
						data: { stream: 'out', line: `tick ${++n}`, at: new Date().toISOString() }
					}),
				500
			);
			sock.once('close', () => clearInterval(tick));
			return;
		}
		default:
			try {
				const event = (name: string, data: unknown) => send({ id: frame.id, event: name, data });
				const answer = answerOp(frame.op, p, event);
				if (answer) return ok(answer);
			} catch (e) {
				if (e instanceof FsFail) return fail(e.code, e.message);
				return fail('internal', String(e));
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
