// Caddy admin API over its root-only Unix socket. The panel generates the whole JSON config; the agent
// loads it (atomic) and persists it to /etc/caddy/atc.json so a Caddy restart comes back with the same config.
import http from 'node:http';
import { X509Certificate } from 'node:crypto';
import {
	chmod,
	chown,
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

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

defineOp('caddy.config.load', async ({ config }) => {
	const json = JSON.stringify(config, null, 2);
	const r = await adminRequest('POST', '/load', json);
	if (r.status !== 200)
		throw new AgentError('bad_request', `caddy rejected the config: ${parseLoadError(r.body)}`);
	// it holds the secrets the panel knows its own proxy by: not for the accounts of hosted apps
	await writePrivate(CADDY_CONFIG_FILE, json + '\n', await caddyGid());
	const warnings = r.body.trim() ? r.body.split('\n').filter(Boolean) : [];
	return { ok: true as const, warnings };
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
	const tmp = `${path}.tmp`;
	await writeFile(tmp, body, { mode: 0o640 });
	await chown(tmp, 0, gid);
	await chmod(tmp, 0o640);
	await rename(tmp, path);
}

defineOp('caddy.certs.sync', async ({ files }) => {
	const gid = await caddyGid();
	await mkdir(CADDY_CERTS_DIR, { recursive: true, mode: 0o750 });
	await chown(CADDY_CERTS_DIR, 0, gid);
	await chmod(CADDY_CERTS_DIR, 0o750);
	const keep = new Set<string>();
	for (const f of files) {
		await writePrivate(join(CADDY_CERTS_DIR, `${f.name}.crt`), f.cert, gid);
		await writePrivate(join(CADDY_CERTS_DIR, `${f.name}.key`), f.key, gid);
		keep.add(`${f.name}.crt`).add(`${f.name}.key`);
	}
	// what no certificate needs any more (renewed, site removed) goes; only our own pairs are touched
	for (const entry of await readdir(CADDY_CERTS_DIR))
		if (/^[a-f0-9]{64}\.(crt|key)$/.test(entry) && !keep.has(entry))
			await rm(join(CADDY_CERTS_DIR, entry), { force: true });
	return { ok: true as const, dir: CADDY_CERTS_DIR };
});
