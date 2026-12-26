// The certificate of the mail server. Caddy gets and renews it, as for every name of the server; the
// mail server runs in a container and reads its own copy, which it takes up by itself when the files
// change. See docs/research/mail-server.md.
import { X509Certificate } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { publiclyTrusted } from '../../../src/lib/shared/node/public-trust.ts';
import { exec } from '../exec.ts';
import { writeDurable } from '../os/system-file.ts';
import { CADDY_CERTS_DIR, CADDY_DATA_DIR } from './caddy.ts';
import { OWN_AUTHORITY } from './certs.ts';
import { defineOp } from './registry.ts';

export type Pair = { cert: string; key: string };
export type CertPlaces = { store: string; loaded: string };
const PLACES: CertPlaces = { store: join(CADDY_DATA_DIR, 'certificates'), loaded: CADDY_CERTS_DIR };
const SELF_DAYS = 825;
/** A certificate signed by itself is made anew this long before its end. */
const SELF_RENEW_MS = 30 * 86_400_000;

const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const text = (path: string): Promise<string | null> => readFile(path, 'utf8').catch(() => null);

/** The certificate, when it is one for this name that is valid now. */
export function covers(pem: string, domain: string, now = Date.now()): X509Certificate | null {
	try {
		const c = new X509Certificate(pem);
		const valid = Date.parse(c.validFrom) <= now && now < Date.parse(c.validTo);
		return valid && c.checkHost(domain) !== undefined ? c : null;
	} catch {
		return null;
	}
}

/** Every pair Caddy has: the ones it got itself and the ones the panel gave it. */
async function pairs(at: CertPlaces): Promise<[string, string][]> {
	const out: [string, string][] = [];
	for (const issuer of await names(at.store)) {
		if (issuer === OWN_AUTHORITY) continue;
		for (const n of await names(join(at.store, issuer))) {
			const base = join(at.store, issuer, n, n);
			out.push([`${base}.crt`, `${base}.key`]);
		}
	}
	for (const f of await names(at.loaded))
		if (f.endsWith('.crt'))
			out.push([join(at.loaded, f), join(at.loaded, `${f.slice(0, -4)}.key`)]);
	return out;
}

type Roots = readonly string[] | undefined;
/**
 * The valid pair for the name that ends last, among those everybody accepts; one of an authority of
 * the owner's own only when there is no other.
 */
export async function caddyPair(
	domain: string,
	at: CertPlaces = PLACES,
	roots?: Roots
): Promise<(Pair & { trusted: boolean }) | null> {
	let best: (Pair & { trusted: boolean; end: number }) | null = null;
	for (const [certFile, keyFile] of await pairs(at)) {
		const cert = await text(certFile);
		const c = cert === null ? null : covers(cert, domain);
		if (!cert || !c) continue;
		const end = Date.parse(c.validTo);
		const trusted = publiclyTrusted(cert, roots);
		if (best && (best.trusted === trusted ? best.end >= end : best.trusted)) continue;
		const key = await text(keyFile);
		if (key) best = { cert, key, trusted, end };
	}
	return best && { cert: best.cert, key: best.key, trusted: best.trusted };
}

async function selfSigned(domain: string): Promise<Pair> {
	const dir = await mkdtemp(join(tmpdir(), 'atc-mail-cert-'));
	try {
		const [cert, key] = [join(dir, 'cert.pem'), join(dir, 'key.pem')];
		// prettier-ignore
		await exec('openssl', [
			'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
			'-keyout', key, '-out', cert, '-days', String(SELF_DAYS),
			'-subj', '/O=Self-signed mail server', '-addext', `subjectAltName=DNS:${domain}`
		], { timeoutMs: 30_000 });
		return { cert: await readFile(cert, 'utf8'), key: await readFile(key, 'utf8') };
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The folder of the certificates; one that leads elsewhere is refused. */
async function certsDir(dir: string): Promise<string> {
	const root = await realpath(dir).catch(() => null);
	if (root === null) throw new AgentError('not_found', `${dir}: no such folder`);
	const certs = join(root, 'certs');
	await mkdir(certs, { recursive: true, mode: 0o700 });
	if (!(await lstat(certs)).isDirectory())
		throw new AgentError('forbidden', `${certs}: not a folder of its own`);
	return certs;
}

export async function syncCert(
	dir: string,
	domain: string,
	at: CertPlaces = PLACES,
	owner: { uid: number; gid: number } = { uid: 0, gid: 0 },
	roots?: Roots
): Promise<{ source: 'authority' | 'self'; notAfter: string; changed: boolean }> {
	const certs = await certsDir(dir);
	const [certFile, keyFile] = [join(certs, 'fullchain.pem'), join(certs, 'privkey.pem')];
	const [oldCert, oldKey] = [await text(certFile), await text(keyFile)];
	let pair: Pair | null = await caddyPair(domain, at, roots);
	if (!pair) {
		// what is there stays while it is good: a new one each time would reload the mail server
		const old = oldCert && oldKey ? covers(oldCert, domain) : null;
		const keep = old !== null && Date.parse(old.validTo) - Date.now() > SELF_RENEW_MS;
		pair = keep ? { cert: oldCert!, key: oldKey! } : await selfSigned(domain);
	}
	const changed = pair.cert !== oldCert || pair.key !== oldKey;
	if (changed) {
		await writeDurable(keyFile, pair.key, { mode: 0o600, ...owner });
		await writeDurable(certFile, pair.cert, { mode: 0o600, ...owner });
	}
	const c = new X509Certificate(pair.cert);
	return {
		source: publiclyTrusted(pair.cert, roots) ? 'authority' : 'self',
		notAfter: new Date(c.validTo).toISOString(),
		changed
	};
}

defineOp('mail.cert.sync', ({ dir, domain }) => syncCert(dir, domain));
