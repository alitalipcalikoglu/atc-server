// Gathers the facts behind the home page's setup card. The Caddy calls are cached: the card is a
// glance, "Yenile" and the sites page ask again.
import { youngerThan } from '#lib/shared/age.js';
import { getRules } from '#lib/server/notify/events.js';
import { and, count, eq } from 'drizzle-orm';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { getPlan } from '#lib/server/backup/backup-plan.js';
import { Cached } from '#lib/server/platform/cache.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { getDb, isMigrated } from '#lib/server/db/index.js';
import { notificationChannel, user } from '#lib/server/db/schema.js';
import { panelSite } from '#lib/server/sites/names.js';
import { certStatus } from '#lib/sites.js';
import { setupChecks, type SetupCheck } from '#lib/setup-checks.js';

export type SetupStatus = {
	checks: SetupCheck[];
	domain: string | null;
	httpsOn: boolean;
	certNotAfter: string | null;
	enabledChannels: number;
};

/** A certificate not seen yet is asked for again this often: Caddy gets it seconds after a change. */
export const CERT_RECHECK_MS = 15_000;

/**
 * Whether a cached Caddy answer is too old to say "waiting for a certificate": the panel restarts
 * right after its domain changes, so the first answer is read before the certificate exists.
 */
export function recheckCert(
	cert: { kind: string; notAfter: string | null },
	cachedAt: number | null,
	now: number
): boolean {
	const waiting = cert.kind === 'renewal_due' && cert.notAfter === null;
	return waiting && cachedAt !== null && !youngerThan(cachedAt, CERT_RECHECK_MS, now);
}

const caddyCache = new Cached('home.caddy', ['home', 'sites'], 5 * 60_000, () => getCaddyInfo());

export async function setupStatus(userId: number, agentUp: boolean): Promise<SetupStatus> {
	const db = getDb();
	let caddy = agentUp ? await caddyCache.get() : null;
	const panel = panelSite();
	const certOf = (c: typeof caddy) =>
		certStatus({
			tls: panel.domain && panel.tls ? 'auto' : 'none',
			domains: panel.domain ? [panel.domain] : [],
			certs: c?.certs ?? null,
			now: Date.now(),
			warnDays: getRules(db).certDays
		});
	let cert = certOf(caddy);
	if (agentUp && recheckCert(cert, caddyCache.peek()?.at ?? null, Date.now())) {
		caddy = await caddyCache.refresh();
		cert = certOf(caddy);
	}
	const channels = db
		.select({ n: count() })
		.from(notificationChannel)
		.where(eq(notificationChannel.enabled, true))
		.get()!.n;
	const twoFactor = db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.id, userId), eq(user.totpEnabled, true)))
		.get();
	return {
		checks: setupChecks({
			dbMigrated: isMigrated(),
			agentUp,
			caddyRunning: caddy?.reachable ? caddy.running : null,
			domain: panel.domain,
			tls: panel.tls,
			cert,
			twoFactor: twoFactor !== undefined,
			backupScheduled: getPlan().enabled && listRepos().some((r) => r.scheduled),
			enabledChannels: channels
		}),
		domain: panel.domain,
		httpsOn: panel.tls,
		certNotAfter: cert.notAfter,
		enabledChannels: channels
	};
}
