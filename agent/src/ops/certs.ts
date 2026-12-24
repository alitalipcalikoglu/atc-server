// The certificates Caddy keeps on disk: list, replace, remove. Caddy renews them itself (in the last
// third of their life) and deletes a certificate two weeks after it expired; these ops are for the
// cases in between. Caddy has no API for this, so a replacement goes: take the domain out of
// automatic HTTPS, move its files away, put it back, and wait for the new certificate to appear.
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { defineOp } from './registry.ts';
import { adminRequest, CADDY_DATA_DIR, parseCert, parseLoadError } from './caddy.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';

type Json = Record<string, unknown>;
type Server = Json & {
	routes?: { match?: { host?: string[] }[] }[];
	automatic_https?: Json & { skip?: string[] };
};

/** Caddy's directory name for a domain (`*.example.com` is stored as `wildcard_.example.com`). */
export const certDirName = (domain: string): string => domain.replace(/^\*/, 'wildcard_');

const servers = (config: unknown): Server[] =>
	Object.values(
		(config as { apps?: { http?: { servers?: Record<string, Server> } } } | null)?.apps?.http
			?.servers ?? {}
	);

/** Whether the running configuration asks Caddy for a certificate of `domain`. */
export function wantsCertificate(config: unknown, domain: string): boolean {
	return servers(config).some(
		(s) =>
			!s.automatic_https?.skip?.includes(domain) &&
			(s.routes ?? []).some((r) => (r.match ?? []).some((h) => h.host?.includes(domain)))
	);
}

/** The same configuration with `domain` left out of automatic HTTPS; its route stays. */
export function withoutCertificate(config: unknown, domain: string): Json {
	const copy = structuredClone(config) as Json;
	for (const s of servers(copy))
		s.automatic_https = {
			...s.automatic_https,
			skip: [...new Set([...(s.automatic_https?.skip ?? []), domain])]
		};
	return copy;
}

/** `gaveUp`: every issuer refused and Caddy only waits for its next try. */
export type CertFailure = { error: string; gaveUp: boolean };

export type RenewDeps = {
	dataDir: string;
	request: (
		method: string,
		path: string,
		body?: string
	) => Promise<{ status: number; body: string }>;
	/** What Caddy's log says about the domain since `since`. */
	lastError: (domain: string, since: number) => Promise<CertFailure | null>;
	emit: (line: string) => void;
	waitMs: number;
	pollMs: number;
};

const list = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);

/** Issuer directories that hold a complete certificate of `name`. */
async function issuersOf(root: string, name: string): Promise<string[]> {
	const out: string[] = [];
	for (const issuer of await list(root)) {
		const files = await list(join(root, issuer, name));
		if (files.includes(`${name}.crt`) && files.includes(`${name}.key`)) out.push(issuer);
	}
	return out;
}

export async function renewCertificate(
	domain: string,
	d: RenewDeps
): Promise<{ notAfter: string }> {
	const root = join(d.dataDir, 'certificates');
	const keep = join(d.dataDir, 'atc-replaced');
	const name = certDirName(domain);
	const current = async (): Promise<unknown> => {
		const r = await d.request('GET', '/config/');
		if (r.status !== 200) throw new AgentError('exec_failed', `caddy admin returned ${r.status}`);
		return JSON.parse(r.body || 'null') as unknown;
	};
	const load = async (config: unknown): Promise<void> => {
		const r = await d.request('POST', '/load', JSON.stringify(config));
		if (r.status !== 200)
			throw new AgentError('bad_request', `caddy rejected the config: ${parseLoadError(r.body)}`);
	};
	const move = async (from: string, to: string, issuer: string): Promise<void> => {
		const target = join(to, issuer, name);
		await rm(target, { recursive: true, force: true });
		await mkdir(dirname(target), { recursive: true });
		await rename(join(from, issuer, name), target);
	};

	const config = await current();
	if (!wantsCertificate(config, domain))
		throw new AgentError('bad_request', `${domain} is not served with automatic HTTPS`);
	const since = Date.now();
	const old = await issuersOf(root, name);
	await load(withoutCertificate(config, domain));
	const moved: string[] = [];
	try {
		for (const issuer of old) {
			await move(root, keep, issuer);
			moved.push(issuer);
		}
		if (old.length > 0) d.emit(`The old certificate of ${domain} is set aside`);
	} finally {
		await load(config);
	}
	d.emit(`Asking for a new certificate of ${domain}`);
	const end = Date.now() + d.waitMs;
	let failure: CertFailure | null = null;
	// the site has no HTTPS while this waits: stop as soon as Caddy says that it was refused
	while (Date.now() < end && !failure?.gaveUp) {
		await sleep(d.pollMs);
		const [issuer] = await issuersOf(root, name);
		if (!issuer) {
			failure = await d.lastError(domain, since);
			continue;
		}
		const cert = parseCert(await readFile(join(root, issuer, name, `${name}.crt`), 'utf8'), '');
		await rm(keep, { recursive: true, force: true });
		d.emit(`New certificate from ${cert.issuer}, valid until ${cert.notAfter}`);
		return { notAfter: cert.notAfter };
	}
	const reason = failure?.error ?? 'no answer in time';
	if (moved.length > 0) {
		// a site with its old certificate is better than a site without one
		const now = await current();
		await load(withoutCertificate(now, domain));
		for (const issuer of moved) await move(keep, root, issuer);
		await load(now);
		await rm(keep, { recursive: true, force: true });
		d.emit(`The old certificate of ${domain} is back in use`);
	}
	throw new AgentError('exec_failed', `no new certificate: ${reason}`);
}

/** The newest error about `domain` in Caddy's JSON log lines. */
export function certError(lines: string, domain: string): CertFailure | null {
	let found: CertFailure | null = null;
	for (const line of lines.split('\n')) {
		if (!line.includes(domain) || !line.includes('"level":"error"')) continue;
		try {
			const e = JSON.parse(line) as { msg?: string; error?: string };
			const error = (e.error ?? e.msg)?.slice(0, 500);
			if (error) found = { error, gaveUp: e.msg === 'will retry' };
		} catch {
			/* not a JSON line */
		}
	}
	return found;
}

async function journalError(domain: string, since: number): Promise<CertFailure | null> {
	const r = await exec(
		'journalctl',
		['-u', 'caddy', '--since', `@${Math.floor(since / 1000)}`, '-o', 'cat', '--no-pager', '-q'],
		{ timeoutMs: 15_000 }
	).catch(() => null);
	return r && certError(r.stdout, domain);
}

/**
 * Where Caddy keeps what its own authority signed (HTTPS of the panel under an address): made for
 * hours and renewed by Caddy alone. They are no certificates of a domain: nothing to wait for,
 * to renew by hand, to warn about before their end, or to delete as unused.
 */
export const OWN_AUTHORITY = 'local';

/** Every certificate of a domain in Caddy's storage, with the id it is kept under. */
export async function storedCerts(
	root: string
): Promise<(ReturnType<typeof parseCert> & { id: string })[]> {
	const certs: (ReturnType<typeof parseCert> & { id: string })[] = [];
	for (const issuer of await list(root)) {
		if (issuer === OWN_AUTHORITY) continue;
		for (const name of await list(join(root, issuer))) {
			const file = join(root, issuer, name, `${name}.crt`);
			const pem = await readFile(file, 'utf8').catch(() => null);
			if (!pem) continue;
			try {
				const cert = parseCert(pem, file);
				certs.push({
					...cert,
					// some issuers leave the subject empty; the directory always names the domain
					domain: cert.domain || name.replace(/^wildcard_/, '*'),
					id: `${issuer}/${name}`
				});
			} catch {
				/* unreadable certificate */
			}
		}
	}
	return certs;
}

defineOp('caddy.certs', async () => ({
	certs: await storedCerts(join(CADDY_DATA_DIR, 'certificates'))
}));

let renewing = false;
defineOp('caddy.cert.renew', async ({ domain }, ctx) => {
	if (renewing) throw new AgentError('conflict', 'another certificate is being replaced');
	renewing = true;
	try {
		const r = await renewCertificate(domain, {
			dataDir: CADDY_DATA_DIR,
			request: adminRequest,
			lastError: journalError,
			emit: (line) => ctx.emit('log', { line }),
			waitMs: 120_000,
			pollMs: 1500
		});
		return { ok: true as const, ...r };
	} finally {
		renewing = false;
	}
});

defineOp('caddy.cert.remove', async ({ id }) => {
	if (id.split('/')[0] === OWN_AUTHORITY)
		throw new AgentError('bad_request', `${id}: a certificate of the own authority`);
	const path = join(CADDY_DATA_DIR, 'certificates', id);
	if ((await list(path)).length === 0) throw new AgentError('not_found', `${id}: no certificate`);
	await rm(path, { recursive: true, force: true });
	return { ok: true as const };
});
