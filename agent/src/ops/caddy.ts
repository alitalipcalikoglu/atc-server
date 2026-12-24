// Caddy admin API over its root-only Unix socket. The panel generates the whole JSON config; the agent
// loads it (atomic) and persists it to /etc/caddy/atc.json so a Caddy restart comes back with the same config.
import { forgetStarts } from '../os/units.ts';
import { writeDurable } from '../os/system-file.ts';
import http from 'node:http';
import { X509Certificate } from 'node:crypto';
import { chmod, chown, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { oneAtATime } from '../one-at-a-time.ts';

/**
 * Everything that changes the config Caddy runs takes this turn: a load by the panel, and the
 * steps of a certificate renewal that read the config, change it and put it back. Without it the
 * renewal put back a config it had read before the panel loaded a newer one (audit 2026-12-23).
 */
export const caddyTurn = <T>(fn: () => Promise<T>): Promise<T> => oneAtATime('caddy-config', fn);

export const CADDY_ADMIN_SOCKET = process.env.CADDY_ADMIN_SOCKET ?? '/run/caddy/admin.sock';
export const CADDY_CONFIG_FILE = process.env.CADDY_CONFIG_FILE ?? '/etc/caddy/atc.json';
export const CADDY_DATA_DIR = process.env.CADDY_DATA_DIR ?? '/var/lib/caddy/.local/share/caddy';
/** The panel's own (wildcard) certificates, loaded by Caddy with `load_files`. */
export const CADDY_CERTS_DIR = process.env.CADDY_CERTS_DIR ?? '/etc/caddy/atc-certs';

type AdminResponse = { status: number; body: string };
export function adminRequest(
	method: string,
	path: string,
	body?: string,
	socketPath = CADDY_ADMIN_SOCKET
): Promise<AdminResponse> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				socketPath,
				method,
				path,
				headers: {
					host: 'localhost',
					...(body !== undefined
						? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
						: {})
				},
				timeout: 30_000
			},
			(res) => {
				let data = '';
				res.setEncoding('utf8');
				res.on('data', (c: string) => (data += c));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
			}
		);
		req.on('timeout', () => req.destroy(new Error('caddy admin timeout')));
		req.on('error', (e) => reject(new AgentError('exec_failed', `caddy admin: ${e.message}`)));
		if (body !== undefined) req.write(body);
		req.end();
	});
}

async function caddyVersion(): Promise<string | null> {
	try {
		return (await exec('caddy', ['version'])).stdout.trim().split(' ')[0] ?? null;
	} catch {
		return null;
	}
}

defineOp('caddy.status', async () => {
	const version = await caddyVersion();
	let running = false;
	let configLoaded = false;
	try {
		const r = await adminRequest('GET', '/config/');
		running = r.status === 200;
		configLoaded = running && r.body.trim() !== 'null' && r.body.trim() !== '';
	} catch {
		/* not running */
	}
	return { running, version, configLoaded };
});

defineOp('caddy.config.get', async () => {
	const r = await adminRequest('GET', '/config/');
	if (r.status !== 200) throw new AgentError('exec_failed', `caddy admin returned ${r.status}`);
	return { config: JSON.parse(r.body || 'null') as unknown };
});

export function parseLoadError(body: string): string {
	try {
		const j = JSON.parse(body) as { error?: string };
		return j.error ?? body;
	} catch {
		return body;
	}
}

type LoadDeps = {
	request: typeof adminRequest;
	write: (json: string) => Promise<void>;
	/** Whether Caddy's unit runs. */
	running: () => Promise<boolean>;
	/** `caddy validate` of a config; throws with Caddy's words when it is refused. */
	validate: (json: string) => Promise<void>;
	start: () => Promise<void>;
};
const loadDeps: LoadDeps = {
	request: adminRequest,
	write: async (json) => writePrivate(CADDY_CONFIG_FILE, json, await caddyGid()),
	running: () =>
		exec('systemctl', ['is-active', '--quiet', 'caddy'], { okCodes: [0, 3, 4] }).then(
			(r) => r.code === 0
		),
	validate: async (json) => {
		const file = `${CADDY_CONFIG_FILE}.check`;
		await writePrivate(file, json, await caddyGid());
		try {
			const r = await exec('caddy', ['validate', '--config', file], {
				timeoutMs: 60_000,
				okCodes: [0, 1]
			});
			if (r.code !== 0)
				throw new AgentError(
					'bad_request',
					`caddy rejected the config: ${r.stderr.trim().split('\n').at(-1)?.slice(0, 1000) ?? ''}`
				);
		} finally {
			await rm(file, { force: true });
		}
	},
	// somebody's save: systemd's count of earlier starts must not keep Caddy down
	start: async () => {
		await forgetStarts('caddy');
		await exec('systemctl', ['restart', 'caddy'], { timeoutMs: 90_000 });
	}
};

/**
 * Loads a config and writes it to the file Caddy starts from. When Caddy does not run there is
 * nobody to load it: a file that names a certificate which is gone keeps Caddy from starting, and
 * with it the panel and every site, and no load could ever repair it (audit 2026-12-23). The
 * config is checked by Caddy's own `validate` then, written, and the unit is started with it.
 */
export async function loadConfig(config: unknown, d: LoadDeps = loadDeps): Promise<string[]> {
	const json = JSON.stringify(config, null, 2) + '\n';
	let r: AdminResponse;
	try {
		r = await d.request('POST', '/load', json);
	} catch (err) {
		if (await d.running().catch(() => true)) throw err;
		await d.validate(json);
		await d.write(json);
		await d.start();
		return ['caddy was not running: it was started with this config'];
	}
	if (r.status !== 200)
		throw new AgentError('bad_request', `caddy rejected the config: ${parseLoadError(r.body)}`);
	// it holds the secrets the panel knows its own proxy by: not for the accounts of hosted apps
	await d.write(json);
	return r.body.trim() ? r.body.split('\n').filter(Boolean) : [];
}

/**
 * A config handed over in pieces: all sites are one config, and one message to the agent holds
 * 1 MiB. Past that no site could be saved or removed any more (audit 2026-12-23).
 */
export const STAGED_MAX_BYTES = 32 * 1024 * 1024;
const STAGED_MS = 120_000;
let stagedConfig: { id: string; parts: string[]; bytes: number; at: number } | null = null;

export function stagePart(id: string, seq: number, text: string, now = Date.now()): number {
	if (stagedConfig && now - stagedConfig.at > STAGED_MS) stagedConfig = null;
	// a new config replaces one that was never taken: there is one at a time
	if (seq === 0) stagedConfig = { id, parts: [], bytes: 0, at: now };
	const s = stagedConfig;
	if (!s || s.id !== id || s.parts.length !== seq)
		throw new AgentError('conflict', 'the pieces of the config did not come in order');
	if (s.bytes + text.length > STAGED_MAX_BYTES) {
		stagedConfig = null;
		throw new AgentError('bad_request', 'the config is larger than 32 MiB');
	}
	s.parts.push(text);
	s.bytes += text.length;
	return s.bytes;
}

/** The config of a call: given whole, or the one handed over in pieces (taken once). */
export function takeConfig(given: unknown, staged: string | undefined, now = Date.now()): unknown {
	if (staged === undefined) {
		if (given === undefined) throw new AgentError('bad_request', 'no config was given');
		return given;
	}
	const s = stagedConfig;
	stagedConfig = null;
	if (!s || s.id !== staged || now - s.at > STAGED_MS)
		throw new AgentError('not_found', 'the config handed over in pieces is no longer kept');
	try {
		return JSON.parse(s.parts.join('')) as unknown;
	} catch {
		throw new AgentError('bad_request', 'the pieces of the config are no JSON together');
	}
}

defineOp('caddy.config.part', ({ id, seq, text }) =>
	Promise.resolve({ ok: true as const, bytes: stagePart(id, seq, text) })
);

defineOp('caddy.config.load', ({ config, staged }) => {
	const whole = takeConfig(config, staged);
	return caddyTurn(async () => ({ ok: true as const, warnings: await loadConfig(whole) }));
});

defineOp('caddy.config.check', async ({ config, staged }) => {
	const json = JSON.stringify(takeConfig(config, staged), null, 2) + '\n';
	try {
		await loadDeps.validate(json);
		return { ok: true };
	} catch (err) {
		return { ok: false, error: err instanceof Error ? err.message.slice(0, 1000) : String(err) };
	}
});

defineOp('caddy.upstreams', async () => {
	const r = await adminRequest('GET', '/reverse_proxy/upstreams');
	if (r.status !== 200) throw new AgentError('exec_failed', `caddy admin returned ${r.status}`);
	const list = JSON.parse(r.body || '[]') as {
		address: string;
		num_requests: number;
		fails: number;
	}[];
	return {
		upstreams: list.map((u) => ({
			address: u.address,
			numRequests: u.num_requests,
			fails: u.fails
		}))
	};
});

export function parseCert(pem: string, path: string) {
	const c = new X509Certificate(pem);
	const sans = (c.subjectAltName ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter((s) => s.startsWith('DNS:'))
		.map((s) => s.slice(4));
	const cn = /CN=([^\n]+)/.exec(c.subject)?.[1] ?? sans[0] ?? '';
	const issuer = (/^O=([^\n]+)/m.exec(c.issuer) ?? /^CN=([^\n]+)/m.exec(c.issuer))?.[1] ?? c.issuer;
	return {
		domain: cn,
		issuer,
		sans,
		notBefore: new Date(c.validFrom).toISOString(),
		notAfter: new Date(c.validTo).toISOString(),
		path
	};
}

defineOp('caddy.reload', async () => {
	await exec('systemctl', ['reload', 'caddy'], { timeoutMs: 60_000 });
	return { ok: true as const };
});

/** Where Caddy keeps the root certificate of its own authority (the key beside it is never read). */
export const authorityRoot = (dataDir = CADDY_DATA_DIR): string =>
	join(dataDir, 'pki', 'authorities', 'local', 'root.crt');

export async function readAuthority(file = authorityRoot()): Promise<string | null> {
	const pem = await readFile(file, 'utf8').catch(() => null);
	if (!pem || pem.length > 16_384) return null;
	try {
		// what is handed out is a certificate and nothing else
		return new X509Certificate(pem).toString();
	} catch {
		return null;
	}
}

defineOp('caddy.authority', async () => ({ pem: await readAuthority() }));

/** Caddy's group: the owner group of its home (the Debian/Ubuntu package makes user and group caddy). */
async function caddyGid(): Promise<number> {
	return (await stat(dirname(dirname(dirname(CADDY_DATA_DIR))))).gid;
}

/** Writes a file readable by root and Caddy only, atomically. */
async function writePrivate(path: string, body: string, gid: number): Promise<void> {
	await writeDurable(path, body, { mode: 0o640, uid: 0, gid });
}

const OWN_PAIR = /^([a-f0-9]{64})\.(crt|key)$/;

/**
 * Removes the panel's own pairs that are not in `keep`. Refused while the config on the disk
 * still names one of them: Caddy starts from that file, and with a file of it missing it does not
 * start at all. The pairs used to go before the config that no longer named them was loaded, and
 * a load that was refused, or an agent that ended in between, left exactly that (audit 2026-12-23).
 */
export async function pruneCerts(
	keep: readonly string[],
	dir = CADDY_CERTS_DIR,
	configFile = CADDY_CONFIG_FILE
): Promise<number> {
	const kept = new Set(keep);
	const gone = (await readdir(dir).catch(() => [] as string[])).filter((e) => {
		const m = OWN_PAIR.exec(e);
		return m !== null && !kept.has(m[1] ?? '');
	});
	if (gone.length === 0) return 0;
	const saved = await readFile(configFile, 'utf8').catch(() => '');
	const named = gone.find((e) => saved.includes(join(dir, e)));
	if (named)
		throw new AgentError('conflict', `the saved config still names ${named}: nothing was removed`);
	for (const entry of gone) await rm(join(dir, entry), { force: true });
	return gone.length;
}

defineOp('caddy.certs.sync', ({ files, prune }) =>
	caddyTurn(async () => {
		const gid = await caddyGid();
		await mkdir(CADDY_CERTS_DIR, { recursive: true, mode: 0o750 });
		await chown(CADDY_CERTS_DIR, 0, gid);
		await chmod(CADDY_CERTS_DIR, 0o750);
		for (const f of files) {
			await writePrivate(join(CADDY_CERTS_DIR, `${f.name}.crt`), f.cert, gid);
			await writePrivate(join(CADDY_CERTS_DIR, `${f.name}.key`), f.key, gid);
		}
		// what no certificate needs any more (renewed, site removed); only our own pairs are touched
		if (prune !== false) await pruneCerts(files.map((f) => f.name));
		return { ok: true as const, dir: CADDY_CERTS_DIR };
	})
);

defineOp('caddy.certs.prune', ({ keep }) =>
	caddyTurn(async () => ({ ok: true as const, removed: await pruneCerts(keep) }))
);
