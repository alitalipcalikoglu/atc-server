// Orders a wildcard certificate over ACME (RFC 8555) with the DNS-01 challenge: the validation TXT
// record `_acme-challenge.<zone name>` is opened at the DNS provider, checked by the CA and removed
// again, whatever happened. The panel's ACME account key is made once and kept encrypted.
// Under ATC_E2E_FAKE_STATS=1 no CA is asked: the TXT record still comes and goes at the fake
// provider, and the certificate is a self-signed one from openssl.
import { fake } from '#lib/server/fake.js';
import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as m from '#lib/paraglide/messages.js';
import acme from 'acme-client';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { zoneOf } from './provider.js';
import { DnsError, type DnsProvider, type DnsZone } from './types.js';

export type Issued = {
	cert: string;
	key: string;
	fingerprint: string;
	notBefore: string;
	notAfter: string;
	issuer: string;
};
export type IssueOptions = {
	provider: DnsProvider;
	emit: (line: string) => void;
	/** The CA's directory (config.ACME_DIRECTORY unless a test gives Pebble's). */
	directory?: string;
	/** How long the CA may take to see the record: tries and the wait between them. */
	backoff?: { attempts: number; min: number; max: number };
	/** Wait until the record resolves before asking the CA (a test CA with its own DNS skips it). */
	verify?: boolean;
	db?: Db;
};

/** What the certificate says about itself. */
export function describeCert(cert: string): Omit<Issued, 'cert' | 'key'> {
	const x = new X509Certificate(cert);
	const issuer = (/^O=([^\n]+)/m.exec(x.issuer) ?? /^CN=([^\n]+)/m.exec(x.issuer))?.[1] ?? x.issuer;
	return {
		fingerprint: createHash('sha256').update(x.raw).digest('hex'),
		notBefore: new Date(x.validFrom).toISOString(),
		notAfter: new Date(x.validTo).toISOString(),
		issuer
	};
}

/** The panel's account at this CA: made on first use, the key kept encrypted. */
async function account(directory: string, db: Db): Promise<{ key: string; url: string | null }> {
	const saved = getSetting('acme_account', db);
	if (saved && saved.directory === directory)
		return { key: decryptSecret(saved.keyEnc), url: saved.url };
	const key = (await acme.crypto.createPrivateEcdsaKey()).toString();
	setSetting('acme_account', { directory, keyEnc: encryptSecret(key), url: null }, db);
	return { key, url: null };
}

const run = promisify(execFile);

/** E2E: a self-signed certificate for the name, after the same TXT round trip at the fake provider. */
async function fakeIssue(name: string, o: IssueOptions): Promise<Issued> {
	await openRecord(name, 'e2e-key-authorization', o);
	const dir = await mkdtemp(join(tmpdir(), 'atc-fake-cert-'));
	try {
		await run('openssl', [
			'req',
			'-x509',
			'-newkey',
			'ec',
			'-pkeyopt',
			'ec_paramgen_curve:prime256v1',
			'-nodes',
			'-days',
			'90',
			'-subj',
			`/O=ATC E2E CA/CN=${name}`,
			'-addext',
			`subjectAltName=DNS:${name}`,
			'-keyout',
			join(dir, 'key.pem'),
			'-out',
			join(dir, 'cert.pem')
		]);
		const cert = await readFile(join(dir, 'cert.pem'), 'utf8');
		const key = await readFile(join(dir, 'key.pem'), 'utf8');
		o.emit(`Certificate issued for ${name}`);
		return { cert, key, ...describeCert(cert) };
	} finally {
		await rm(dir, { recursive: true, force: true });
		await closeRecord(name, o);
	}
}

/** Orders a certificate for one wildcard name; throws the CA's or the provider's reason. */
export async function issueWildcard(name: string, o: IssueOptions): Promise<Issued> {
	if (fake() && !o.directory) return fakeIssue(name, o);
	const db = o.db ?? getDb();
	const directory = o.directory ?? config.ACME_DIRECTORY;
	const acct = await account(directory, db);
	const backoff = o.backoff ?? { attempts: 10, min: 5_000, max: 30_000 };
	const client = new acme.Client({
		directoryUrl: directory,
		accountKey: acct.key,
		...(acct.url ? { accountUrl: acct.url } : {}),
		backoffAttempts: backoff.attempts,
		backoffMin: backoff.min,
		backoffMax: backoff.max
	});
	const [keyBuf, csr] = await acme.crypto.createCsr(
		{ altNames: [name] },
		await acme.crypto.createPrivateEcdsaKey()
	);
	o.emit(`Ordering a certificate for ${name} at ${new URL(directory).host}`);
	const cert = await client.auto({
		csr,
		termsOfServiceAgreed: true,
		challengePriority: ['dns-01'],
		// the CA is asked only once the record can be seen (default and authoritative resolvers)
		skipChallengeVerification: o.verify === false,
		challengeCreateFn: async (_authz, challenge, keyAuthorization) => {
			if (challenge.type !== 'dns-01') throw new Error(`Unexpected challenge ${challenge.type}`);
			await openRecord(name, keyAuthorization, o);
		},
		challengeRemoveFn: async () => {
			await closeRecord(name, o);
		}
	});
	const saved = getSetting('acme_account', db);
	if (saved && !saved.url)
		setSetting('acme_account', { ...saved, url: client.getAccountUrl() }, db);
	o.emit(`Certificate issued for ${name}`);
	const key = keyBuf.toString();
	return { cert, key, ...describeCert(cert) };
}

// acme-client opens and removes the record in two callbacks; the record's id is kept in between
const opened = new Map<string, { zone: DnsZone; id: string }>();

async function openRecord(name: string, value: string, o: IssueOptions): Promise<void> {
	const zone = zoneOf(name, await o.provider.zones());
	if (!zone) throw new DnsError(m.dns_error_no_zone({ domain: name }));
	const record = `_acme-challenge.${name.replace(/^\*\./, '')}`;
	o.emit(`Opening the TXT record ${record}`);
	const txt = await o.provider.create(zone, { type: 'TXT', name: record, content: value });
	opened.set(name, { zone, id: txt.id });
	o.emit('Waiting until the record can be seen');
}

async function closeRecord(name: string, o: IssueOptions): Promise<void> {
	const txt = opened.get(name);
	opened.delete(name);
	if (!txt) return;
	o.emit(`Removing the TXT record _acme-challenge.${name.replace(/^\*\./, '')}`);
	await o.provider.remove(txt.zone, txt.id).catch((err: unknown) => {
		o.emit(
			`The TXT record could not be removed: ${err instanceof Error ? err.message : String(err)}`
		);
	});
}
