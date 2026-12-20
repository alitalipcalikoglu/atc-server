// Pure helpers for the sites UI: certificate status, domain summaries and release rows.
import type { Tone } from '#lib/components/app/tone.js';

export type Cert = { domain: string; sans: string[]; notAfter: string };
export type CertKind = 'valid' | 'renewal_due' | 'expired' | 'none' | 'unknown';
export type CertState = { kind: CertKind; notAfter: string | null };

const DAY_MS = 86_400_000;

/** Whether `cert` covers `domain`, including one-label wildcards (`*.example.com`). */
export function certCovers(cert: Pick<Cert, 'domain' | 'sans'>, domain: string): boolean {
	const names = [cert.domain, ...cert.sans];
	return names.some((n) => {
		if (n === domain) return true;
		if (!n.startsWith('*.')) return false;
		const rest = domain.slice(domain.indexOf('.') + 1);
		return domain.includes('.') && rest === n.slice(2);
	});
}

/**
 * TLS state of a site. `certs` is null when Caddy could not be asked. With automatic HTTPS a
 * domain without a certificate counts as overdue; the soonest expiry decides for several domains.
 */
export function certStatus(input: {
	tls: 'auto' | 'none';
	domains: readonly string[];
	certs: readonly Cert[] | null;
	now: number;
	/** Days left at which a certificate counts as overdue: the alert rule's `certDays`. */
	warnDays: number;
}): CertState {
	if (input.tls === 'none') return { kind: 'none', notAfter: null };
	if (input.certs === null) return { kind: 'unknown', notAfter: null };
	let soonest: number | null = null;
	for (const domain of input.domains) {
		const ends = input.certs
			.filter((c) => certCovers(c, domain))
			.map((c) => Date.parse(c.notAfter))
			.filter((t) => Number.isFinite(t));
		if (ends.length === 0) return { kind: 'renewal_due', notAfter: null };
		const best = Math.max(...ends);
		soonest = soonest === null ? best : Math.min(soonest, best);
	}
	if (soonest === null) return { kind: 'renewal_due', notAfter: null };
	const notAfter = new Date(soonest).toISOString();
	if (soonest <= input.now) return { kind: 'expired', notAfter };
	// the same limit as the alert (notify/rules.ts): the page and the warning say it on the same day
	if (soonest - input.now <= input.warnDays * DAY_MS) return { kind: 'renewal_due', notAfter };
	return { kind: 'valid', notAfter };
}

export const certTone = (kind: CertKind): Tone =>
	kind === 'valid' ? 'ok' : kind === 'renewal_due' ? 'warn' : kind === 'expired' ? 'err' : 'muted';

/** First domain plus the count of the others, for a table cell. */
export function domainSummary(domains: readonly string[]): { first: string; more: number } {
	return { first: domains[0] ?? '', more: Math.max(0, domains.length - 1) };
}

/** Public address of a site, or null while it is off or has only wildcard domains. */
export function siteUrl(s: Pick<SiteView, 'domains' | 'tls' | 'enabled'>): string | null {
	const domain = s.domains.find((d) => !d.startsWith('*.'));
	return s.enabled && domain ? `${s.tls === 'auto' ? 'https' : 'http'}://${domain}` : null;
}

export const shortCommit = (commit: string | null): string => (commit ? commit.slice(0, 7) : '');

/** Whole seconds between two ISO times, or null while unfinished or unparsable. */
export function deploySeconds(startedAt: string, finishedAt: string | null): number | null {
	if (!finishedAt) return null;
	const ms = Date.parse(finishedAt) - Date.parse(startedAt);
	return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 1000) : null;
}

/** "12 s" or "3 dk 5 sn"-style is language specific; callers format minutes and seconds. */
export const splitDuration = (seconds: number): { minutes: number; seconds: number } => ({
	minutes: Math.floor(seconds / 60),
	seconds: seconds % 60
});

/** Directory name of a release path (".../releases/20260101-120000" -> "20260101-120000"). */
export const releaseLabel = (releaseDir: string | null): string =>
	releaseDir ? (releaseDir.split('/').filter(Boolean).pop() ?? releaseDir) : '';

export type SiteKind = 'static' | 'app' | 'container' | 'proxy';
export const SITE_KINDS: readonly SiteKind[] = ['static', 'app', 'container', 'proxy'];

/** A site as the pages show it. */
export type SiteView = {
	id: string;
	name: string;
	domains: string[];
	kind: SiteKind;
	upstream: string;
	appId: string;
	appName: string;
	/** `containerRef` of the container and the port inside it. */
	container: string;
	containerPort: string;
	tls: 'auto' | 'none';
	spa: boolean;
	enabled: boolean;
	/** The container is not running: visitors get "unavailable". */
	unreachable: boolean;
};

/** Form state of the site dialog and the settings tab (domains stay one text block). */
export type SiteValues = {
	name: string;
	domains: string;
	kind: SiteKind;
	upstream: string;
	appId: string;
	container: string;
	containerPort: string;
	tls: boolean;
	spa: boolean;
};

export const emptySiteValues = (): SiteValues => ({
	name: '',
	domains: '',
	kind: 'static',
	upstream: '',
	appId: '',
	container: '',
	containerPort: '',
	tls: true,
	spa: false
});

export const valuesOf = (s: SiteView): SiteValues => ({
	name: s.name,
	domains: s.domains.join('\n'),
	kind: s.kind,
	upstream: s.upstream,
	appId: s.appId,
	container: s.container,
	containerPort: s.containerPort,
	tls: s.tls === 'auto',
	spa: s.spa
});

/** The dialog currently open on the sites list. */
export type ActiveSite =
	| { kind: 'create' }
	/** Without a site the dialog asks which one. */
	| { kind: 'https'; site: SiteView | null; on: boolean }
	| { kind: 'edit' | 'toggle' | 'delete'; site: SiteView }
	| null;
