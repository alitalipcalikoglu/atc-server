// Pure helpers for the sites UI: certificate status, domain summaries and release rows.
import type { Tone } from '#lib/components/app/tone.js';
import { inCidr, isIpv4 } from '#lib/shared/vpn-net.js';

export type Cert = {
	domain: string;
	sans: string[];
	notAfter: string;
	/** Kept by the panel, not shown to anybody: it serves no domain. */
	idle?: boolean;
};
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
			.filter((c) => !c.idle && certCovers(c, domain))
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
	/** The same names as people read them (`çiçek.com` for `xn--iek-1lab.com`), in the same order. */
	readable: string[];
	kind: SiteKind;
	upstream: string;
	appId: string;
	appName: string;
	/** `containerRef` of the container and the port inside it. */
	container: string;
	containerPort: string;
	tls: 'auto' | 'none';
	spa: boolean;
	/** The certificate of an `https://` upstream is checked; null: as `upstreamVerifiedByDefault`. */
	upstreamVerify: boolean | null;
	enabled: boolean;
	/** Of its settings: the form sends it back, so that nobody's change is written over. */
	revision: string;
	/** The container is not running: visitors get "unavailable". */
	unreachable: boolean;
	/** Its stored rules cannot be read: it answers 503 to everybody until they are set again. */
	closed: boolean;
	/** Closed as its request limit or firewall does not run. */
	unguarded: boolean;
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
	/** null: as `upstreamVerifiedByDefault` says for the upstream typed in. */
	upstreamVerify: boolean | null;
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
	spa: false,
	upstreamVerify: null
});

export const valuesOf = (s: SiteView): SiteValues => ({
	name: s.name,
	domains: s.readable.join('\n'),
	kind: s.kind,
	upstream: s.upstream,
	appId: s.appId,
	container: s.container,
	containerPort: s.containerPort,
	tls: s.tls === 'auto',
	spa: s.spa,
	upstreamVerify: s.upstreamVerify
});

/** The dialog currently open on the sites list. */
export type ActiveSite =
	| { kind: 'create' }
	/** Without a site the dialog asks which one. */
	| { kind: 'https'; site: SiteView | null; on: boolean }
	| { kind: 'edit' | 'toggle' | 'delete'; site: SiteView }
	| null;

/** Loopback, private, link-local and shared (CGNAT, VPN) IPv4 ranges. */
const LOCAL_V4 = [
	['127.0.0.0', 8],
	['10.0.0.0', 8],
	['172.16.0.0', 12],
	['192.168.0.0', 16],
	['169.254.0.0', 16],
	['100.64.0.0', 10]
] as const;

/**
 * `localhost` or an IPv4 address of this machine or its local network. Only a real address counts:
 * a name such as `10.example.com` is a name, whatever it starts with.
 */
export function isLocalAddress(host: string): boolean {
	if (host === 'localhost') return true;
	if (!isIpv4(host)) return false;
	return LOCAL_V4.some(([net, bits]) => inCidr(host, net, bits));
}

/**
 * Whether the certificate of an `https://` upstream is checked when the site does not say: no public
 * certificate exists for a local address, so there it is not; a name and a public address are.
 */
export function upstreamVerifiedByDefault(upstream: string): boolean {
	if (!upstream.startsWith('https://')) return true;
	const address = upstream.slice('https://'.length);
	return !isLocalAddress(address.slice(0, address.lastIndexOf(':')));
}

/** What opens a site that is closed to everybody but its owner (`gate` of its rules). */
export const GATE_PATH = '/.atc-open';
export const gateLink = (url: string, key: string): string => `${url}${GATE_PATH}?key=${key}`;
export type GateView = {
	/** Null: its time is over, and the site is open to nobody. */
	link: string | null;
	until: string | null;
	/** Without HTTPS whoever is on the way sees the link and the cookie. */
	plain: boolean;
};
