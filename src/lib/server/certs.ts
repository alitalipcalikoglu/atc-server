// The certificates page: Caddy's certificates joined with the domains that need them, the job that
// replaces one, and the removal of those that nothing uses.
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
import { certStatus } from '#lib/sites.js';
import { certRows, type CertRow, type TlsDomain } from '#lib/certs.js';
import type { PanelSite } from '#lib/server/caddy/config.js';

export const CERT_JOB = 'caddy.cert';

/** Every domain Caddy serves with automatic HTTPS: the panel's own and those of the enabled sites. */
export function tlsDomains(db: Db = getDb(), panel: PanelSite = panelSite()): TlsDomain[] {
	const out: TlsDomain[] = panel.domain && panel.tls ? [{ domain: panel.domain, site: null }] : [];
	for (const s of listSites(db))
		if (s.enabled && s.tls === 'auto')
			out.push(...parseDomains(s).map((domain) => ({ domain, site: s.name })));
	return out;
}

/** null when Caddy's certificates could not be read. */
export async function listCertRows(): Promise<CertRow[] | null> {
	const { certs } = await getCaddyInfo();
	return certs && certRows(certs, tlsDomains(), Date.now());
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
					const state = certStatus({ tls: 'auto', domains: [domain], certs, now: Date.now() });
					if (state.kind === 'valid') emit(`${domain} already has a certificate`);
					else await askCert(domain, emit);
				}
			} catch (e) {
				setSiteTls(row.id, 'none');
				await applyCaddy();
				emit('HTTPS is off again; the site stays reachable over http');
				throw e;
			}
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** Removes `ids`, or every unused certificate; one that serves a domain is never touched. */
export async function removeUnusedCerts(id?: string): Promise<number> {
	const rows = (await listCertRows()) ?? [];
	const unused = rows.flatMap((r) => (r.id !== null && !r.used ? [r.id] : []));
	const targets = id === undefined ? unused : unused.filter((u) => u === id);
	if (id !== undefined && targets.length === 0) throw new Error(`${id} is in use or gone`);
	for (const target of targets) await agent.call('caddy.cert.remove', { id: target });
	return targets.length;
}
