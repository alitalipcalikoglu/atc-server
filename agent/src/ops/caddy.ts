// Caddy admin API over its root-only Unix socket. The panel generates the whole JSON config; the agent
// loads it (atomic) and persists it to /etc/caddy/atc.json so a Caddy restart comes back with the same config.
import http from 'node:http';
import { X509Certificate } from 'node:crypto';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineOp } from './registry.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

export const CADDY_ADMIN_SOCKET = process.env.CADDY_ADMIN_SOCKET ?? '/run/caddy/admin.sock';
export const CADDY_CONFIG_FILE = process.env.CADDY_CONFIG_FILE ?? '/etc/caddy/atc.json';
export const CADDY_DATA_DIR = process.env.CADDY_DATA_DIR ?? '/var/lib/caddy/.local/share/caddy';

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
	const tmp = `${CADDY_CONFIG_FILE}.tmp`;
	await writeFile(tmp, json + '\n', { mode: 0o644 });
	await rename(tmp, CADDY_CONFIG_FILE);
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
	const issuer = /O=([^\n]+)/.exec(c.issuer)?.[1] ?? c.issuer;
	return {
		domain: cn,
		issuer,
		sans,
		notBefore: new Date(c.validFrom).toISOString(),
		notAfter: new Date(c.validTo).toISOString(),
		path
	};
}

defineOp('caddy.certs', async () => {
	const root = join(CADDY_DATA_DIR, 'certificates');
	const certs: ReturnType<typeof parseCert>[] = [];
	for (const issuerDir of await readdir(root).catch(() => [] as string[])) {
		const issuerPath = join(root, issuerDir);
		for (const domainDir of await readdir(issuerPath).catch(() => [] as string[])) {
			const file = join(issuerPath, domainDir, `${domainDir}.crt`);
			const pem = await readFile(file, 'utf8').catch(() => null);
			if (!pem) continue;
			try {
				certs.push(parseCert(pem, file));
			} catch {
				/* unreadable cert */
			}
		}
	}
	return { certs };
});

defineOp('caddy.reload', async () => {
	await exec('systemctl', ['reload', 'caddy'], { timeoutMs: 60_000 });
	return { ok: true as const };
});
