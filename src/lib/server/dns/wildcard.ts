// Wildcard certificates: which names need one (the `*.` domains of the enabled HTTPS sites), the
// stored certificates, getting one as a job, the files Caddy loads and the daily renewal.
import { errMessage } from '#lib/shared/error-message.js';
import { say } from '#lib/server/notify/text.js';
import { siteAccess } from '#lib/server/vpn/caddy.js';
import { eq } from 'drizzle-orm';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { getDb, type Db, type DbOrTx } from '#lib/server/db/index.js';
import { dnsCert } from '#lib/server/db/schema.js';
import { runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { listSites, parseDomains } from '#lib/server/sites/site-rows.js';
import type { CertFile } from '#lib/certs.js';
import { offNames } from '#lib/server/caddy/held-certs.js';
import { issueWildcard } from './acme.js';
import { currentProvider } from './provider.js';
import { uploadedFor } from '#lib/server/sites/uploaded-certs.js';

export const WILDCARD_JOB = 'dns.cert';
/** Renewed this long before the end (Let's Encrypt certificates last 90 days). */
export const RENEW_DAYS = 30;
/** A failed try is not repeated sooner than this, so a broken token does not hammer the CA. */
const RETRY_HOURS = 12;
/** Storage id prefix in the certificate list, apart from Caddy's own `<issuer>/<domain>` ids. */
export const WILDCARD_ID = 'atc-dns/';

export type DnsCertRow = typeof dnsCert.$inferSelect;
export const isWildcard = (domain: string): boolean => domain.startsWith('*.');

/**
 * The names the panel certifies itself: wildcards, and the names of VPN-only sites (they may have
 * no public record for Caddy's own challenge) while a DNS provider is connected. A name the owner's
 * own certificate covers needs none.
 */
export function wantedWildcards(db: DbOrTx = getDb()): string[] {
	const out = new Set<string>();
	const access = siteAccess(db);
	const uploaded = uploadedFor(db);
	for (const s of listSites(db))
		if (s.enabled && s.tls === 'auto') {
			const own = access(s).ownCert;
			for (const d of parseDomains(s)) if ((isWildcard(d) || own) && !uploaded(d)) out.add(d);
		}
	return [...out].sort();
}

export const listDnsCerts = (db: Db = getDb()): DnsCertRow[] => db.select().from(dnsCert).all();

/** The issued certificates as entries of the certificate list (Caddy's and these side by side). */
export function wildcardCertFiles(db: Db = getDb()): CertFile[] {
	const use = inUse(db, new Date());
	return listDnsCerts(db).flatMap((r) =>
		r.cert && r.notBefore && r.notAfter
			? [
					{
						id: `${WILDCARD_ID}${r.name}`,
						domain: r.name,
						sans: [r.name],
						issuer: r.issuer ?? '',
						notBefore: r.notBefore,
						notAfter: r.notAfter,
						...(use(r) ? {} : { idle: true })
					}
				]
			: []
	);
}

/**
 * Which of them Caddy gets: those a site needs, and the ones still good of sites that are off (they
 * say so over HTTPS). Caddy looks after no name a loaded certificate covers: one that was only kept,
 * of a site that is public again, was shown to its end and past it, and none was ordered instead.
 */
function inUse(db: Db, now: Date): (r: DnsCertRow) => boolean {
	const wanted = new Set(wantedWildcards(db));
	const off = new Set(offNames(db));
	return (r) =>
		wanted.has(r.name) || (off.has(r.name) && Date.parse(r.notAfter ?? '') > now.getTime());
}
/** Whether the panel's own certificate for the name is among those Caddy gets. */
export function loadedFor(db: Db = getDb(), now = new Date()): (domain: string) => boolean {
	const use = inUse(db, now);
	const names = new Set(listDnsCerts(db).flatMap((r) => (r.cert && use(r) ? [r.name] : [])));
	return (domain) => names.has(domain);
}

/** What the agent writes for Caddy: one pair per certificate in use, named by its fingerprint. */
export function certFilesForCaddy(
	db: Db = getDb(),
	now = new Date()
): { name: string; cert: string; key: string }[] {
	const use = inUse(db, now);
	return listDnsCerts(db).flatMap((r) =>
		r.cert && r.keyEnc && r.fingerprint && use(r)
			? [{ name: r.fingerprint, cert: r.cert, key: decryptSecret(r.keyEnc) }]
			: []
	);
}

function record(name: string, values: Partial<DnsCertRow>, db: Db): void {
	const now = new Date().toISOString();
	db.insert(dnsCert)
		.values({ name, createdAt: now, ...values })
		.onConflictDoUpdate({ target: dnsCert.name, set: values })
		.run();
}

/** Forgets a certificate nothing serves any more. */
export function removeDnsCert(name: string, db: Db = getDb()): void {
	db.delete(dnsCert).where(eq(dnsCert.name, name)).run();
}

type Apply = () => Promise<unknown>;

/**
 * Gets (or renews) the certificate of one wildcard name as a job: the DNS provider opens the
 * validation record, the CA issues, the certificate is stored and Caddy loads it.
 */
export function startWildcardJob(
	name: string,
	apply: Apply,
	opts: { directory?: string; db?: Db } = {}
): Job {
	const db = opts.db ?? getDb();
	return startJob(
		`${WILDCARD_JOB}:${name}`,
		async (emit) => {
			const provider = currentProvider(db);
			if (!provider) throw new Error('No DNS provider is set up (Settings › DNS).');
			const triedAt = new Date().toISOString();
			try {
				const got = await issueWildcard(name, { provider, emit, directory: opts.directory, db });
				record(
					name,
					{
						cert: got.cert,
						keyEnc: encryptSecret(got.key),
						fingerprint: got.fingerprint,
						notBefore: got.notBefore,
						notAfter: got.notAfter,
						issuer: got.issuer,
						triedAt,
						error: null
					},
					db
				);
				resolve('cert.failed', name, { title: say('wildcard_ok', { name }) }, { db });
				emit('Loading the certificate into Caddy');
				await apply();
				return { ok: true, notAfter: got.notAfter };
			} catch (err) {
				const error = errMessage(err);
				record(name, { triedAt, error }, db);
				fire(
					'cert.failed',
					name,
					{
						severity: 'warning',
						title: say('wildcard_failed', { name }),
						body: say('wildcard_failed_body', { error, hours: RETRY_HOURS }),
						data: { name }
					},
					{ db }
				);
				throw err;
			}
		},
		{ exclusive: true }
	);
}

/** Is the name due: no certificate yet or one close to its end, and no recent failed try? */
export function isDue(row: DnsCertRow | undefined, now: Date): boolean {
	if (
		row?.error &&
		row.triedAt &&
		now.getTime() - Date.parse(row.triedAt) < RETRY_HOURS * 3_600_000
	)
		return false;
	if (!row?.notAfter) return true;
	return Date.parse(row.notAfter) - now.getTime() < RENEW_DAYS * 86_400_000;
}

/**
 * Starts a job for every wanted name that is due (none without a DNS provider). A certificate
 * whose name no site serves any more is kept until it ends: switching a site off and on again, or
 * a change Caddy refused and the panel took back, used to cost the certificate and its key, and
 * the page says it is kept. It goes when it has run out, when it never was
 * issued, or when the administrator removes it. Called after a site change and once a day.
 */
export function ensureWildcards(apply: Apply, db: Db = getDb(), now = new Date()): string[] {
	const wanted = wantedWildcards(db);
	const rows = new Map(listDnsCerts(db).map((r) => [r.name, r]));
	for (const [name, row] of rows)
		if (!wanted.includes(name)) {
			const valid =
				row.cert !== null && row.notAfter !== null && Date.parse(row.notAfter) > now.getTime();
			if (!valid) removeDnsCert(name, db);
			// nobody waits for it any more: a failed try is no trouble of anyone's
			if (!valid || row.error)
				resolve('cert.failed', name, { title: say('wildcard_gone', { name }) }, { db });
		}
	if (!currentProvider(db)) return [];
	const started: string[] = [];
	for (const name of wanted) {
		if (!isDue(rows.get(name), now) || runningJob(`${WILDCARD_JOB}:${name}`)) continue;
		try {
			startWildcardJob(name, apply, { db });
			started.push(name);
		} catch (err) {
			log.warn({ err, name }, 'wildcard certificate job not started');
		}
	}
	return started;
}
