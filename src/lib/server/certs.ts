// The certificates page: Caddy's certificates joined with the domains that need them, the job that
// replaces one, and the removal of those that nothing uses.
import { panelRouting, panelTwin } from '#lib/server/panel-routing.js';
import { getRules } from '#lib/server/notify/events.js';
import { agent } from '#lib/server/agent/client.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import {
	applyCaddy,
	listSites,
	panelSite,
	parseDomains,
	setSiteTls,
	type SiteRow
} from '#lib/server/sites.js';
import { removeUploadedCert, UPLOADED_ID, uploadedFor } from '#lib/server/uploaded-certs.js';
import { certStatus } from '#lib/sites.js';
import { certRows, type CertRow, type TlsDomain } from '#lib/certs.js';
import type { PanelSite } from '#lib/server/caddy/config.js';
import {
	isWildcard,
	listDnsCerts,
	removeDnsCert,
	RENEW_DAYS,
	startWildcardJob,
	WILDCARD_ID
} from '#lib/server/dns/wildcard.js';

export const CERT_JOB = 'caddy.cert';

/** Every domain Caddy serves with automatic HTTPS: the panel's own and those of the enabled sites. */
export function tlsDomains(db: Db = getDb(), panel: PanelSite = panelSite()): TlsDomain[] {
	const twin = panelTwin(panel.domain, panelRouting(db).canonical);
	const out: TlsDomain[] =
		panel.domain && panel.tls
			? [panel.domain, ...(twin ? [twin] : [])].map((domain) => ({ domain, site: null }))
			: [];
	for (const s of listSites(db))
		if (s.enabled && s.tls === 'auto')
			out.push(...parseDomains(s).map((domain) => ({ domain, site: s.name })));
	return out;
}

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

/** Asks for a certificate of `domain` and waits for it; rejects with the issuer's reason. */
async function askCert(
	domain: string,
	emit: (line: string) => void
): Promise<{ notAfter: string }> {
	return agent.call(
		'caddy.cert.renew',
		{ domain },
		{
			timeoutMs: 5 * 60_000,
			onEvent: (event, data) => {
				if (event === 'log') emit(String((data as { line?: string }).line ?? ''));
			}
		}
	);
}

export function renewCert(domain: string): Job {
	if (uploadedFor()(domain)) throw new Error(`${domain} is served with an uploaded certificate`);
	if (isWildcard(domain)) return startWildcardJob(domain, () => applyCaddy());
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
export function firstCerts(row: Pick<SiteRow, 'id' | 'domains'>): Job {
	const domains = parseDomains(row);
	return startJob(
		`${CERT_JOB}:${domains[0]}`,
		async (emit) => {
			const { certs } = await getCaddyInfo();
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
					else if (isWildcard(domain))
						emit(`${domain}: the certificate is obtained through the DNS provider`);
					else if (state.kind === 'valid') emit(`${domain} already has a certificate`);
					else await askCert(domain, emit);
				}
			} catch (e) {
				// only for the names it was asked for: domains changed meanwhile keep what was chosen
				if (setSiteTls(row.id, 'none', undefined, row.domains)) {
					await applyCaddy();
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
