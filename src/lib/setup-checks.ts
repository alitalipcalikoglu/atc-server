// The "setup status" card of the home page: what the panel needs to run and what a finished setup
// has, each with its state and the page that changes it. Pure; labels are added by the card.
import type { CertState } from '#lib/sites.js';

export const SETUP_CHECK_IDS = [
	'database',
	'agent',
	'caddy',
	'domain',
	'https',
	'twoFactor',
	'backup',
	'notifications'
] as const;
export type SetupCheckId = (typeof SETUP_CHECK_IDS)[number];
/** todo: the panel runs without it, but the setup is not finished; unknown: could not be asked. */
export type SetupState = 'ok' | 'todo' | 'error' | 'unknown';
export type SetupCheck = { id: SetupCheckId; state: SetupState; href: string | null };

export type SetupFacts = {
	dbMigrated: boolean;
	agentUp: boolean;
	/** null when the agent could not be asked. */
	caddyRunning: boolean | null;
	domain: string | null;
	tls: boolean;
	cert: CertState;
	twoFactor: boolean;
	/** The schedule is on and a repository takes part in it. */
	backupScheduled: boolean;
	enabledChannels: number;
};

const done = (ok: boolean): SetupState => (ok ? 'ok' : 'todo');

export function httpsState(f: Pick<SetupFacts, 'domain' | 'tls' | 'cert'>): SetupState {
	if (!f.tls) return 'todo';
	// under the server's address Caddy's own authority signs and renews: no certificate to wait for
	if (!f.domain) return 'ok';
	if (f.cert.kind === 'unknown') return 'unknown';
	if (f.cert.kind === 'expired') return 'error';
	return done(f.cert.kind === 'valid');
}

export function setupChecks(f: SetupFacts): SetupCheck[] {
	const rows: Record<SetupCheckId, [SetupState, string | null]> = {
		database: [f.dbMigrated ? 'ok' : 'error', null],
		agent: [f.agentUp ? 'ok' : 'error', null],
		caddy: [
			f.caddyRunning === null ? 'unknown' : f.caddyRunning ? 'ok' : 'error',
			'/server/services/caddy.service'
		],
		domain: [done(f.domain !== null), '/sites?tab=panel'],
		https: [httpsState(f), '/sites?tab=panel'],
		twoFactor: [done(f.twoFactor), '/settings?tab=security'],
		backup: [done(f.backupScheduled), '/backups?tab=plan'],
		notifications: [done(f.enabledChannels > 0), '/notifications?tab=channels']
	};
	return SETUP_CHECK_IDS.map((id) => ({
		id,
		state: rows[id][0],
		// a finished row needs no button
		href: rows[id][0] === 'ok' ? null : rows[id][1]
	}));
}
