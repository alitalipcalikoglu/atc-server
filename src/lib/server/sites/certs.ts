// The certificates page: Caddy's certificates joined with the domains that need them, the job that
// replaces one, and the removal of those that nothing uses.
import { currentProvider } from '#lib/server/dns/provider.js';
import { getRules } from '#lib/server/notify/events.js';
import { agent } from '#lib/server/agent/client.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { getJob, runningJob, settled, startJob, type Job } from '#lib/server/platform/jobs.js';
import { oneAtATime } from '#lib/server/platform/one-at-a-time.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { panelSite, served } from '#lib/server/sites/names.js';
import { parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { setSiteTls } from '#lib/server/sites/sites.js';
import { removeUploadedCert, UPLOADED_ID, uploadedFor } from '#lib/server/sites/uploaded-certs.js';
import { certStatus } from '#lib/sites.js';
import { certRows, type CertFile, type CertRow, type TlsDomain } from '#lib/certs.js';
import type { PanelSite } from '#lib/server/caddy/site-schema.js';
import {
	isWildcard,
	listDnsCerts,
	removeDnsCert,
	RENEW_DAYS,
	startWildcardJob,
	wantedWildcards,
	WILDCARD_ID,
	WILDCARD_JOB
} from '#lib/server/dns/wildcard.js';

export const CERT_JOB = 'caddy.cert';

/** Every domain Caddy serves with automatic HTTPS: the panel's, the mail server's, the sites'. */
export const tlsDomains = (db: Db = getDb(), panel: PanelSite = panelSite()): TlsDomain[] =>
	served(db, panel).flatMap(({ domain, tls, owner, site }) =>
		tls ? [{ domain, owner, site }] : []
	);

/** null when Caddy's certificates could not be read. */
export async function listCertRows(): Promise<CertRow[] | null> {
	const { certs } = await getCaddyInfo();
	if (!certs) return null;
	// the panel renews the wildcard certificates it got itself RENEW_DAYS before their end and keeps why the last try failed
	const own = new Map(listDnsCerts().map((r) => [r.name, r]));
	return certRows(certs, tlsDomains(), Date.now(), getRules().certDays).map((row) => {
		// nobody renews an uploaded one; its names go back to automatic HTTPS after its end
		if (row.id?.startsWith(UPLOADED_ID)) return { ...row, renewsAt: null, uploaded: true };
		if (!isWildcard(row.domain)) return row;
		return {
			...row,
			renewsAt: row.notAfter
				? new Date(Date.parse(row.notAfter) - RENEW_DAYS * 86_400_000).toISOString()
				: null,
			problem: own.get(row.domain)?.error ?? null
		};
	});
}

/**
 * The agent replaces one certificate at a time and refuses a second call: the calls wait here for
 * their turn. HTTPS switched on at two sites one after the other ended with the second one's
 * HTTPS off again, for a refusal no issuer had given (audit 2026-12-23).
 */
const certTurn = oneAtATime();
let certsWaiting = 0;

type Ask = (domain: string, emit: (line: string) => void) => Promise<{ notAfter: string }>;
/** Asks for a certificate of `domain` and waits for it; rejects with the issuer's reason. */
const askAgent: Ask = (domain, emit) =>
	agent.call(
		'caddy.cert.renew',
		{ domain },
		{
			timeoutMs: 5 * 60_000,
			onEvent: (event, data) => {
				if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
			}
		}
	);
export function askCert(domain: string, emit: (line: string) => void, ask: Ask = askAgent) {
	if (certsWaiting > 0) emit(`${domain}: waiting for another certificate to be finished`);
	certsWaiting++;
	return certTurn(() => ask(domain, emit)).finally(() => certsWaiting--);
}

/**
 * Whether the panel gets the certificate of this name itself (through the DNS provider) instead
 * of Caddy: the one condition for it, the same the config is made by. A VPN-only site's names are
 * among them, not only wildcards: asking Caddy for one waited two minutes for a file Caddy was
 * told not to make, and then switched the site's HTTPS off (audit 2026-12-23).
 */
export const panelGets = (domain: string, db: Db = getDb()): boolean =>
	isWildcard(domain) || wantedWildcards(db).includes(domain);

/** A refusal that says nothing about the certificate: the agent was busy, not the issuer unwilling. */
const notAboutTheCert = (e: unknown): boolean => e instanceof AgentError && e.code === 'conflict';

export function renewCert(domain: string): Job {
	if (uploadedFor()(domain)) throw new Error(`${domain} is served with an uploaded certificate`);
	if (panelGets(domain)) return startWildcardJob(domain, () => applyCaddy());
	return startJob(
		`${CERT_JOB}:${domain}`,
		async (emit) => ({ ok: true, notAfter: (await askCert(domain, emit)).notAfter }),
		{ exclusive: true }
	);
}

/**
 * Follows the certificates of a site whose HTTPS was just switched on. When one is refused, HTTPS is
 * switched off again: Caddy sends visitors to https, so without a certificate the site would be gone.
 */
export function firstCerts(
	row: Pick<SiteRow, 'id' | 'domains'>,
	deps: { ask?: Ask; certs?: () => Promise<CertFile[] | null> } = {}
): Job {
	const domains = parseDomains(row);
	const kind = `${CERT_JOB}:${domains[0]}`;
	// switched off and on again while the first look still waits: that one goes on. Refused, the
	// switch went back in the panel, and Caddy kept sending visitors to https (audit 2026-12-26)
	const under = runningJob(kind);
	if (under) return under;
	return startJob(
		kind,
		async (emit) => {
			const certs = deps.certs ? await deps.certs() : (await getCaddyInfo()).certs;
			try {
				for (const domain of domains) {
					const state = certStatus({
						tls: 'auto',
						domains: [domain],
						certs,
						now: Date.now(),
						warnDays: getRules().certDays
					});
					if (uploadedFor()(domain)) emit(`${domain}: your own certificate is used`);
					else if (panelGets(domain)) {
						if (!currentProvider())
							throw new Error(`${domain}: no DNS provider is set up (Settings › DNS)`);
						emit(`${domain}: the certificate is obtained through the DNS provider`);
						// its own job got it started when the site was saved: its result is said here
						const own = runningJob(`${WILDCARD_JOB}:${domain}`);
						if (own) {
							await settled(own.id, 5 * 60_000);
							emit(
								getJob(own.id)?.status === 'ok'
									? `${domain}: the certificate is there`
									: `${domain}: no certificate yet; the panel tries again by itself`
							);
						}
					} else if (state.kind === 'valid') emit(`${domain} already has a certificate`);
					else await askCert(domain, emit, deps.ask);
				}
			} catch (e) {
				// the issuer said nothing: HTTPS stays as it was chosen
				if (notAboutTheCert(e)) throw e;
				// only for the names it was asked for: domains changed meanwhile keep what was chosen
				if (setSiteTls(row.id, 'none', undefined, row.domains)) {
					await applyCaddy().catch((err: unknown) => caddyLater(err));
					emit('HTTPS is off again; the site stays reachable over http');
				}
				throw e;
			}
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** Removes `ids`, or every unused certificate; one that serves a domain is never touched. */
export async function removeUnusedCerts(id?: string): Promise<number> {
	// an uploaded one goes even while in use: its names get a certificate of Caddy's
	if (id?.startsWith(UPLOADED_ID)) {
		await removeUploadedCert(id.slice(UPLOADED_ID.length), () => applyCaddy());
		return 1;
	}
	const rows = (await listCertRows()) ?? [];
	const unused = rows.flatMap((r) => (r.id !== null && !r.used && !r.uploaded ? [r.id] : []));
	const targets = id === undefined ? unused : unused.filter((u) => u === id);
	if (id !== undefined && targets.length === 0) throw new Error(`${id} is in use or gone`);
	// one the panel got itself is kept until it ends once no site serves its name; this is how it
	// goes sooner. The config is loaded again so that Caddy lets go of its file first.
	const own = targets.filter((t) => t.startsWith(WILDCARD_ID));
	for (const target of own) removeDnsCert(target.slice(WILDCARD_ID.length));
	if (own.length > 0) await applyCaddy();
	for (const target of targets.filter((t) => !own.includes(t)))
		await agent.call('caddy.cert.remove', { id: target });
	return targets.length;
}
