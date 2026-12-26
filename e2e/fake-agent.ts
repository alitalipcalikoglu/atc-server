// TEST ONLY: a stand-in for the root agent on the E2E socket. It speaks the NDJSON protocol for the
// terminal ops (a shell that echoes `echo` lines) so the WebSocket bridge in server/index.mjs can be
// exercised end to end without a pty, for the fs.* ops over an in-memory tree (e2e/fake-fs.ts), and
// for the caddy / panel / job.runSteps ops behind the sites page.
// Every other op answers unknown_op.
import { createServer, type Server, type Socket } from 'node:net';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATA_DIR } from './auth';
import { FsFail, handleFs } from './fake-fs';
import { handleHost } from './fake-host';
import { ops } from '../src/lib/shared/agent/ops';

export const SOCKET_PATH = resolve(DATA_DIR, 'agent.sock');
/** A test that needs Caddy down creates this file (the agent runs in another process). */
export const CADDY_DOWN_FILE = resolve(DATA_DIR, 'caddy-down');
const PROMPT = 'fake$ ';

type Session = {
	id: string;
	user: string;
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

const FAKE_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5FAKEKEY caddy@atc-server\n';
/** What the "workers" repository's ecosystem file evaluates to (apps left without a start file). */
const FAKE_ECOSYSTEM = JSON.stringify([
	{ name: 'web', script: 'server.js' },
	{ name: 'worker', script: 'worker.js', instances: 2, exec_mode: 'cluster' }
]);

/** The package.json every other fake clone carries: three scripts the Deploy tab can run. */
const FAKE_PACKAGE = JSON.stringify({
	name: 'fake-app',
	scripts: { start: 'node index.js', build: 'vite build', test: 'vitest run' }
});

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
	// another shape, passed here and failed on a server (audit 2026-12-26)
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
					user: s.user
				}))
			});
		case 'caddy.status':
			return ok({ running: !existsSync(CADDY_DOWN_FILE), version: 'v2.fake', configLoaded: true });
		case 'system.disks':
			return ok({
				disks: ['/', '/mnt/usb'].map((mount, i) => ({
					mount,
					device: `/dev/sd${'ab'[i]}1`,
					fstype: 'ext4',
					totalBytes: 1e11,
					usedBytes: 4e10,
					availableBytes: 6e10
				}))
			});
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
		case 'caddy.certs.sync':
			return ok({ ok: true, dir: '/etc/caddy/atc-certs' });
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
		case 'pm2.save':
			return ok({ ok: true });
		case 'pm2.logs':
			return ok({ out: [`${str(p.name)} listening`], err: [] });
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
		case 'pm2.flush':
			return ok({ ok: true });
		case 'runtime.list':
			return ok({ runtimes: [] });
		case 'runtime.resolve':
			return ok({ version: 'v24.11.0', lts: 'v24.11.0' });
		case 'runtime.install':
			return ok({
				ok: true,
				path: `/opt/atc-server/runtimes/${str(p.version)}`,
				bin: `/opt/atc-server/runtimes/${str(p.version)}/bin/node`
			});
		case 'runtime.remove':
			return ok({ ok: true });
		case 'job.runSteps': {
			const steps = (p.steps as { name: string; cmd: string; args?: string[]; cwd?: string }[]).map(
				(st) => st
			);
			const log = (step: string, line: string) =>
				send({ id: frame.id, event: 'log', data: { step, stream: 'out', line } });
			for (const st of steps) {
				send({ id: frame.id, event: 'progress', data: { step: st.name, status: 'running' } });
				// a clone of the "broken" repository fails after git created the release directory
				if (st.name === 'clone' && (st.args ?? []).some((a) => a.includes('/broken'))) {
					const dir = (st.args ?? []).at(-1)!;
					try {
						handleFs('fs.mkdir', { path: dir }, () => undefined);
					} catch {
						/* exists */
					}
					handleFs(
						'fs.write',
						{ path: `${dir}/.git-partial`, content: 'x'.repeat(2048), encoding: 'utf8' },
						() => undefined
					);
					log(st.name, 'fatal: repository not found');
					send({
						id: frame.id,
						event: 'progress',
						data: { step: st.name, status: 'failed', code: 128, ms: 5 }
					});
					return ok({
						ok: false,
						steps: steps.map((s) => ({
							name: s.name,
							code: s.name === 'clone' ? 128 : null,
							ms: 5,
							status: s.name === 'clone' ? 'failed' : 'skipped'
						}))
					});
				}
				log(
					st.name,
					st.name === 'commit'
						? 'deadbeef'
						: st.name === 'ls-remote'
							? `${'a'.repeat(40)}\trefs/heads/main`
							: st.name === 'inspect'
								? FAKE_ECOSYSTEM
								: // the copies a deploy takes of the SQLite files first: the step prints their names
									st.name === 'db-copy'
									? 'data/app.db'
									: `fake: ${st.cmd} ${(st.args ?? []).join(' ')}`
				);
				// every other clone brings a package.json with scripts (the Deploy tab lists and runs them)
				if (st.name === 'clone' && !(st.args ?? []).some((a) => a.includes('/workers'))) {
					const dir = (st.args ?? []).at(-1)!;
					const quiet = () => undefined;
					try {
						handleFs('fs.mkdir', { path: dir }, quiet);
					} catch {
						/* exists */
					}
					handleFs(
						'fs.write',
						{ path: `${dir}/package.json`, content: FAKE_PACKAGE, encoding: 'utf8' },
						quiet
					);
				}
				// the build of a static site leaves its output (`dist`) beside the sources
				if (st.name === 'build' && st.cwd) {
					try {
						handleFs('fs.mkdir', { path: `${st.cwd}/dist` }, () => undefined);
					} catch {
						/* exists */
					}
				}
				// a clone of the "workers" repository brings an ecosystem file with it
				if (st.name === 'clone' && (st.args ?? []).some((a) => a.includes('/workers'))) {
					const dir = (st.args ?? []).at(-1)!;
					const quiet = () => undefined;
					try {
						handleFs('fs.mkdir', { path: dir }, quiet);
					} catch {
						/* exists */
					}
					handleFs(
						'fs.write',
						{
							path: `${dir}/ecosystem.config.cjs`,
							content: 'module.exports={apps:[]}',
							encoding: 'utf8'
						},
						quiet
					);
				}
				if (st.name === 'keygen') {
					const key = (st.args ?? [])[(st.args ?? []).indexOf('-f') + 1];
					if (key)
						handleFs(
							'fs.write',
							{ path: `${key}.pub`, content: FAKE_PUBLIC_KEY, encoding: 'utf8' },
							() => undefined
						);
				}
				send({
					id: frame.id,
					event: 'progress',
					data: { step: st.name, status: 'ok', code: 0, ms: 5 }
				});
			}
			return ok({
				ok: true,
				steps: steps.map((st) => ({ name: st.name, code: 0, ms: 5, status: 'ok' }))
			});
		}
		default:
			try {
				const event = (name: string, data: unknown) => send({ id: frame.id, event: name, data });
				if (frame.op.startsWith('fs.') || frame.op === 'disk.parts')
					return ok(handleFs(frame.op, p, event));
				const answer = handleHost(frame.op, p, event);
				if (answer) return ok(answer);
			} catch (e) {
				if (e instanceof FsFail) return fail(e.code, e.message);
				throw e;
			}
			// this agent has no Docker behind it (the panel's own fake holds the containers): what a
			// restore takes away here is simply not there, which is what a real Docker would answer
			if (frame.op === 'docker.container.action' || frame.op === 'docker.volume.remove')
				return fail('not_found', `no such object: ${String(p.id ?? p.name)}`);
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
