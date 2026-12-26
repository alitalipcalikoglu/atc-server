// Orders a wildcard certificate over ACME (RFC 8555) with the DNS-01 challenge: the validation TXT
// record `_acme-challenge.<zone name>` is opened at the DNS provider, checked by the CA and removed
// again, whatever happened. The panel's ACME account key is made once and kept encrypted.
// Under ATC_E2E_FAKE_STATS=1 no CA is asked: the TXT record still comes and goes at the fake
// provider, and the certificate is a self-signed one from openssl.
import { errMessage } from '#lib/shared/error-message.js';
import { fake } from '#lib/server/fake.js';
import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Client } from 'acme-client';
import * as m from '#lib/paraglide/messages.js';
import { config } from '#lib/server/config.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { zoneOf } from './provider.js';
import { DnsError, type DnsProvider, type DnsZone } from './types.js';

/** Loaded at the first certificate, not with the panel (notify/channels/webpush.ts). */
const acmeClient = async () => (await import('acme-client')).default;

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

/**
 * The key of the panel's account at this CA: made on first use, kept encrypted. The address of the
 * account is not kept: the CA gives it for the key at every order. It used to be written down beside
 * the key, and two first orders at once wrote the address of one account beside the key of the other:
 * every renewal was refused from then on (audit 2026-12-26).
 */
export async function accountKey(directory: string, db: Db): Promise<string> {
	const saved = () => {
		const s = getSetting('acme_account', db);
		return s?.directory === directory ? decryptSecret(s.keyEnc) : null;
	};
	const kept = saved();
	if (kept) return kept;
	const acme = await acmeClient();
	const key = (await acme.crypto.createPrivateEcdsaKey()).toString();
	// an order beside this one may have made the account meanwhile
	const theirs = saved();
	if (theirs) return theirs;
	setSetting('acme_account', { directory, keyEnc: encryptSecret(key) }, db);
	return key;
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

/**
 * The account of the key, made when there is none. Asked for before the order: the library tells an
 * account that exists its terms once more, which a CA may refuse as a change of nothing.
 */
async function signIn(client: Client): Promise<void> {
	const known = (): boolean => {
		try {
			return !!client.getAccountUrl();
		} catch {
			return false;
		}
	};
	await client.createAccount({ onlyReturnExisting: true }).catch(() => undefined);
	if (known()) return;
	await client.createAccount({ termsOfServiceAgreed: true }).catch((e: unknown) => {
		// an order beside this one made it in between
		if (!known()) throw e;
	});
}

/** Orders a certificate for one wildcard name; throws the CA's or the provider's reason. */
export async function issueWildcard(name: string, o: IssueOptions): Promise<Issued> {
	if (fake() && !o.directory) return fakeIssue(name, o);
	const db = o.db ?? getDb();
	const directory = o.directory ?? config.ACME_DIRECTORY;
	const key = await accountKey(directory, db);
	const backoff = o.backoff ?? { attempts: 10, min: 5_000, max: 30_000 };
	const acme = await acmeClient();
	const client = new acme.Client({
		directoryUrl: directory,
		accountKey: key,
		backoffAttempts: backoff.attempts,
		backoffMin: backoff.min,
		backoffMax: backoff.max
	});
	await signIn(client);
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
	o.emit(`Certificate issued for ${name}`);
	return { cert, key: keyBuf.toString(), ...describeCert(cert) };
}

// acme-client opens and removes the record in two callbacks; the record's id is kept in between
const opened = new Map<string, { zone: DnsZone; id: string }>();

// The id is written down as well. It was in memory alone, and forgotten before the removal was
// tried: a panel that ended during an order, or a provider that refused the removal, left the
// record for good, and every later order added one more (audit 2026-12-23).
type Challenge = { name: string; record: string; zone: DnsZone; id: string };
const challenges = (db: Db): Challenge[] => getSetting('acme_challenges', db) ?? [];
const forget = (id: string, db: Db): void =>
	setSetting(
		'acme_challenges',
		challenges(db).filter((c) => c.id !== id),
		db
	);

/**
 * Removes the validation records the panel opened and never saw removed; with `name`, those of one
 * name (before its next order), otherwise all but the ones of an order that runs (at the panel's
 * start). Only a record that still carries the id the panel was given is touched: one somebody
 * else put under the same name stays. Returns how many were removed.
 */
export async function sweepChallenges(
	provider: DnsProvider | null,
	db: Db = getDb(),
	name?: string
): Promise<number> {
	if (!provider) return 0;
	const running = new Set([...opened.values()].map((o) => o.id));
	let removed = 0;
	for (const c of challenges(db)) {
		if (name === undefined ? running.has(c.id) : c.name !== name) continue;
		const there = (await provider.records(c.zone, c.record)).some((r) => r.id === c.id);
		if (there) {
			await provider.remove(c.zone, c.id);
			removed += 1;
		}
		forget(c.id, db);
	}
	return removed;
}

async function openRecord(name: string, value: string, o: IssueOptions): Promise<void> {
	const db = o.db ?? getDb();
	const zone = zoneOf(name, await o.provider.zones());
	if (!zone) throw new DnsError(m.dns_error_no_zone({ domain: name }));
	const record = `_acme-challenge.${name.replace(/^\*\./, '')}`;
	// what an earlier order of this name left: the CA would be shown the old value beside the new
	await sweepChallenges(o.provider, db, name).then(
		(n) => n > 0 && o.emit(`Removed ${n} TXT record(s) an earlier order left at ${record}`),
		(err: unknown) =>
			o.emit(`A TXT record of an earlier order could not be removed: ${errMessage(err)}`)
	);
	o.emit(`Opening the TXT record ${record}`);
	const txt = await o.provider.create(zone, { type: 'TXT', name: record, content: value });
	opened.set(name, { zone, id: txt.id });
	setSetting('acme_challenges', [...challenges(db), { name, record, zone, id: txt.id }], db);
	o.emit('Waiting until the record can be seen');
}

async function closeRecord(name: string, o: IssueOptions): Promise<void> {
	const txt = opened.get(name);
	opened.delete(name);
	if (!txt) return;
	o.emit(`Removing the TXT record _acme-challenge.${name.replace(/^\*\./, '')}`);
	await o.provider.remove(txt.zone, txt.id).then(
		() => forget(txt.id, o.db ?? getDb()),
		// it stays written down: removed before the next order of the name, or at the panel's start
		(err: unknown) => {
			o.emit(`The TXT record could not be removed: ${errMessage(err)}`);
		}
	);
}
