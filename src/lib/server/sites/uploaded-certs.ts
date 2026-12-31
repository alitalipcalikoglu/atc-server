// Certificates the owner brings (a bought one, a company CA, a Cloudflare origin certificate): the
// pair is checked when it comes in, the key is encrypted at rest, and while it is valid Caddy serves
// it for every site name it covers and orders none of its own. After its end those names go back to
// automatic HTTPS.
import { publiclyTrusted } from '#lib/shared/node/public-trust.js';
import { z } from 'zod';
import { createPrivateKey, X509Certificate, type KeyObject } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import type { CertFile } from '#lib/certs.js';
import { domainSchema } from '#lib/server/caddy/site-schema.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { uploadedCert } from '#lib/server/db/schema.js';
import { certCovers } from '#lib/sites.js';

export type UploadedCertRow = typeof uploadedCert.$inferSelect;
/** Storage id prefix in the certificate list. */
export const UPLOADED_ID = 'atc-own/';

export type CertProblem =
	| 'cert'
	| 'key'
	| 'key_encrypted'
	| 'mismatch'
	| 'expired'
	| 'not_yet'
	| 'names'
	| 'chain'
	| 'chain_expired';
export class CertInputError extends Error {
	constructor(public readonly problem: CertProblem) {
		super(problem);
	}
}

const BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
const namesOf = (cert: X509Certificate): string[] => [
	...new Set(
		(cert.subjectAltName ?? '')
			.split(', ')
			.flatMap((n) => (n.startsWith('DNS:') ? [n.slice(4).toLowerCase()] : []))
			.filter((n) => domainSchema.safeParse(n).success)
	)
];

/** The certificates in the order a server sends them: the site's own first, each issuer after it. */
function ordered(all: X509Certificate[]): X509Certificate[] {
	const leaf = all.find((c) => !c.ca) ?? all[0];
	const out = [leaf];
	const rest = all.filter((c) => c !== leaf && c.fingerprint256 !== leaf.fingerprint256);
	for (;;) {
		const last = out[out.length - 1];
		// the issuer by name and by signature: a certificate that only carries the name is not it
		const i = rest.findIndex((c) => last.checkIssued(c) && last.verify(c.publicKey));
		if (i < 0) break;
		out.push(...rest.splice(i, 1));
	}
	// one that belongs to another chain would be sent to every visitor for nothing
	if (rest.length) throw new CertInputError('chain');
	return out;
}

/** Reads and checks a pasted pair; throws `CertInputError` with what is wrong. */
export function readPair(certText: string, keyText: string, now = new Date()) {
	const blocks = certText.match(BLOCK) ?? [];
	let all: X509Certificate[];
	try {
		all = blocks.map((b) => new X509Certificate(b));
	} catch {
		throw new CertInputError('cert');
	}
	if (all.length === 0) throw new CertInputError('cert');
	if (/ENCRYPTED/.test(keyText)) throw new CertInputError('key_encrypted');
	let key: KeyObject;
	try {
		key = createPrivateKey(keyText.trim());
	} catch {
		throw new CertInputError('key');
	}
	const chain = ordered(all);
	const leaf = chain[0];
	if (!leaf.checkPrivateKey(key)) throw new CertInputError('mismatch');
	const names = namesOf(leaf);
	if (names.length === 0) throw new CertInputError('names');
	const notBefore = new Date(leaf.validFrom).toISOString();
	const notAfter = new Date(leaf.validTo).toISOString();
	if (Date.parse(notAfter) <= now.getTime()) throw new CertInputError('expired');
	if (Date.parse(notBefore) > now.getTime()) throw new CertInputError('not_yet');
	// browsers refuse the site when a certificate between it and the root is out of date
	if (
		chain
			.slice(1)
			.some(
				(c) => Date.parse(c.validTo) <= now.getTime() || Date.parse(c.validFrom) > now.getTime()
			)
	)
		throw new CertInputError('chain_expired');
	const issuer = /^(?:O|CN)=(.+)$/m.exec(leaf.issuer)?.[1]?.slice(0, 200) ?? '';
	return {
		names,
		cert: chain.map((c) => c.toString().trim()).join('\n') + '\n',
		key: key.export({ type: 'pkcs8', format: 'pem' }).toString(),
		fingerprint: leaf.fingerprint256.replaceAll(':', '').toLowerCase(),
		notBefore,
		notAfter,
		issuer
	};
}

export const listUploadedCerts = (db: DbOrTx = getDb()): UploadedCertRow[] =>
	db.select().from(uploadedCert).orderBy(desc(uploadedCert.notAfter)).all();

const nameList = (r: UploadedCertRow): string[] => z.array(z.string()).parse(JSON.parse(r.names));
const asFile = (r: UploadedCertRow): CertFile => {
	const names = nameList(r);
	return {
		id: `${UPLOADED_ID}${r.fingerprint}`,
		domain: names[0],
		sans: names,
		issuer: r.issuer,
		notBefore: r.notBefore,
		notAfter: r.notAfter
	};
};
export const uploadedCertFiles = (db: DbOrTx = getDb()): CertFile[] =>
	listUploadedCerts(db).map(asFile);

/** Whether a valid uploaded certificate serves the name. */
export function uploadedFor(db: DbOrTx = getDb(), now = new Date()): (domain: string) => boolean {
	const valid = uploadedCertFiles(db).filter((c) => Date.parse(c.notAfter) > now.getTime());
	return (domain) => valid.some((c) => certCovers(c, domain));
}

/** The same, of the ones everybody accepts: mail servers and phones do not take any other. */
export function uploadedTrustedFor(
	db: DbOrTx = getDb(),
	now = new Date()
): (domain: string) => boolean {
	const valid = listUploadedCerts(db).filter((r) => Date.parse(r.notAfter) > now.getTime());
	return (domain) => valid.some((r) => certCovers(asFile(r), domain) && publiclyTrusted(r.cert));
}

/** What the agent writes for Caddy; one past its end is left out. */
export const uploadedForCaddy = (
	db: Db = getDb(),
	now = new Date()
): { name: string; cert: string; key: string }[] =>
	listUploadedCerts(db)
		.filter((r) => Date.parse(r.notAfter) > now.getTime())
		.map((r) => ({ name: r.fingerprint, cert: r.cert, key: decryptSecret(r.keyEnc) }));

type Apply = () => Promise<unknown>;
/** Tries a load again later; set by caddy/load.ts, which reads the certificates from here. */
export const uploadedHooks: { later?: (err: unknown, apply: Apply) => void } = {};
/**
 * Takes this change back when Caddy does not take it: only the rows it added or removed. The table
 * as a whole is not put back, since another admin may have added a certificate meanwhile.
 */
async function changed(work: (db: Db) => void, apply: Apply, db: Db): Promise<void> {
	const before = listUploadedCerts(db);
	work(db);
	const after = new Set(listUploadedCerts(db).map((r) => r.fingerprint));
	const had = new Set(before.map((r) => r.fingerprint));
	const added = [...after].filter((f) => !had.has(f));
	const removed = before.filter((r) => !after.has(r.fingerprint));
	try {
		await apply();
	} catch (e) {
		db.transaction((tx) => {
			for (const f of added) tx.delete(uploadedCert).where(eq(uploadedCert.fingerprint, f)).run();
			for (const r of removed) tx.insert(uploadedCert).values(r).onConflictDoNothing().run();
		});
		// also after a refusal: it takes the refused pair off the disk again
		await apply().catch((err: unknown) => uploadedHooks.later?.(err, apply));
		throw e;
	}
}

/** Stores a checked pair and loads it; the ones whose every name it covers are replaced by it. */
export async function addUploadedCert(
	input: { cert: string; key: string },
	apply: Apply,
	db: Db = getDb()
): Promise<{ names: string[] }> {
	const p = readPair(input.cert, input.key);
	await changed(
		(d) => {
			for (const r of listUploadedCerts(d))
				if (nameList(r).every((n) => certCovers({ domain: p.names[0], sans: p.names }, n)))
					d.delete(uploadedCert).where(eq(uploadedCert.fingerprint, r.fingerprint)).run();
			d.insert(uploadedCert)
				.values({
					fingerprint: p.fingerprint,
					names: JSON.stringify(p.names),
					cert: p.cert,
					keyEnc: encryptSecret(p.key),
					issuer: p.issuer,
					notBefore: p.notBefore,
					notAfter: p.notAfter,
					createdAt: new Date().toISOString()
				})
				.run();
		},
		apply,
		db
	);
	return { names: p.names };
}

export const removeUploadedCert = (
	fingerprint: string,
	apply: Apply,
	db: Db = getDb()
): Promise<void> =>
	changed(
		(d) => d.delete(uploadedCert).where(eq(uploadedCert.fingerprint, fingerprint)).run(),
		apply,
		db
	);

/** One ended since the last look (`hours` ago): its names go back to automatic HTTPS. */
export async function dropEndedCerts(
	apply: Apply,
	hours: number,
	db: Db = getDb(),
	now = new Date()
): Promise<boolean> {
	const ended = listUploadedCerts(db).some((r) => {
		const ago = now.getTime() - Date.parse(r.notAfter);
		return ago >= 0 && ago <= (hours + 1) * 3_600_000;
	});
	if (ended) await apply();
	return ended;
}
