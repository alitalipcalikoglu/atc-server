// Gathers the facts behind the home page's setup card. The Caddy calls are cached: the card is a
// glance, "Yenile" and the sites page ask again.
import { and, count, eq } from 'drizzle-orm';
import { listRepos } from '#lib/server/backup-repos.js';
import { getPlan } from '#lib/server/backups.js';
import { Cached } from '#lib/server/cache.js';
import { getCaddyInfo } from '#lib/server/caddy/status.js';
import { getDb, isMigrated } from '#lib/server/db/index.js';
import { notificationChannel, user } from '#lib/server/db/schema.js';
import { panelSite } from '#lib/server/sites.js';
import { certStatus } from '#lib/sites.js';
import { setupChecks, type SetupCheck } from '#lib/setup-checks.js';

export type SetupStatus = {
	checks: SetupCheck[];
	domain: string | null;
	httpsOn: boolean;
	certNotAfter: string | null;
	enabledChannels: number;
};

const caddyCache = new Cached('home.caddy', ['home', 'sites'], 5 * 60_000, () => getCaddyInfo());

export async function setupStatus(userId: number, agentUp: boolean): Promise<SetupStatus> {
	const db = getDb();
	const caddy = agentUp ? await caddyCache.get() : null;
	const panel = panelSite();
	const cert = certStatus({
		tls: panel.domain && panel.tls ? 'auto' : 'none',
		domains: panel.domain ? [panel.domain] : [],
		certs: caddy?.certs ?? null,
		now: Date.now()
	});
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
		httpsOn: panel.domain !== null && panel.tls,
		certNotAfter: cert.notAfter,
		enabledChannels: channels
	};
}
