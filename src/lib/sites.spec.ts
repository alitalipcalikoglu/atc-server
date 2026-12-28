import { describe, expect, it } from 'vitest';
import {
	certCovers,
	certStatus,
	certTone,
	deploySeconds,
	domainSummary,
	releaseLabel,
	shortCommit,
	siteUrl,
	splitDuration,
	valuesOf,
	type Cert,
	type SiteView,
	isLocalAddress,
	upstreamVerifiedByDefault
} from './sites.js';

const NOW = Date.parse('2026-06-01T00:00:00Z');
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();
const cert = (domain: string, days: number, sans: string[] = [domain]): Cert => ({
	domain,
	sans,
	notAfter: inDays(days)
});

describe('certCovers', () => {
	it('matches the name, the SANs and one-label wildcards', () => {
		expect(certCovers(cert('a.test', 1), 'a.test')).toBe(true);
		expect(certCovers(cert('a.test', 1, ['www.a.test']), 'www.a.test')).toBe(true);
		expect(certCovers(cert('*.a.test', 1, ['*.a.test']), 'blog.a.test')).toBe(true);
		expect(certCovers(cert('*.a.test', 1, ['*.a.test']), 'x.y.a.test')).toBe(false);
		expect(certCovers(cert('a.test', 1), 'b.test')).toBe(false);
	});
});

describe('certStatus', () => {
	const base = { tls: 'auto' as const, now: NOW, warnDays: 7 };
	it('has no certificate to show without TLS', () => {
		expect(certStatus({ ...base, tls: 'none', domains: ['a.test'], certs: [] })).toEqual({
			kind: 'none',
			notAfter: null
		});
	});
	it('is unknown when Caddy could not be asked', () => {
		expect(certStatus({ ...base, domains: ['a.test'], certs: null }).kind).toBe('unknown');
	});
	it('is valid with more than a week left', () => {
		const s = certStatus({ ...base, domains: ['a.test'], certs: [cert('a.test', 40)] });
		expect(s).toEqual({ kind: 'valid', notAfter: inDays(40) });
		expect(certTone(s.kind)).toBe('ok');
	});
	it('is overdue at the set days and when the certificate is missing', () => {
		expect(certStatus({ ...base, domains: ['a.test'], certs: [cert('a.test', 3)] }).kind).toBe(
			'renewal_due'
		);
		expect(certStatus({ ...base, domains: ['a.test'], certs: [cert('a.test', 8)] }).kind).toBe(
			'valid'
		);
		const missing = certStatus({ ...base, domains: ['a.test'], certs: [cert('b.test', 40)] });
		expect(missing).toEqual({ kind: 'renewal_due', notAfter: null });
		expect(certTone(missing.kind)).toBe('warn');
	});
	it('is late on the same day as the alert rule', () => {
		const at = (warnDays: number) =>
			certStatus({ ...base, warnDays, domains: ['a.test'], certs: [cert('a.test', 14)] }).kind;
		expect([13, 14].map(at)).toEqual(['valid', 'renewal_due']);
	});
	it('is expired in the past', () => {
		const s = certStatus({ ...base, domains: ['a.test'], certs: [cert('a.test', -1)] });
		expect(s.kind).toBe('expired');
		expect(certTone(s.kind)).toBe('err');
	});
	it('takes the soonest expiry across domains and the newest certificate per domain', () => {
		const certs = [cert('a.test', 90), cert('b.test', 2), cert('b.test', 60)];
		expect(certStatus({ ...base, domains: ['a.test', 'b.test'], certs }).notAfter).toBe(inDays(60));
		expect(
			certStatus({ ...base, domains: ['a.test', 'c.test'], certs: [cert('a.test', 90)] }).kind
		).toBe('renewal_due');
	});
});

describe('row helpers', () => {
	it('summarises domains as first plus count', () => {
		expect(domainSummary(['a.test'])).toEqual({ first: 'a.test', more: 0 });
		expect(domainSummary(['a.test', 'b.test', 'c.test'])).toEqual({ first: 'a.test', more: 2 });
		expect(domainSummary([])).toEqual({ first: '', more: 0 });
	});
	it('shortens commits and labels releases', () => {
		expect(shortCommit('deadbeefcafe')).toBe('deadbee');
		expect(shortCommit(null)).toBe('');
		expect(releaseLabel('/srv/sites/x/releases/20260101-120000')).toBe('20260101-120000');
		expect(releaseLabel(null)).toBe('');
	});
	it('measures a finished deploy in whole seconds', () => {
		expect(deploySeconds('2026-01-01T00:00:00Z', '2026-01-01T00:01:05Z')).toBe(65);
		expect(deploySeconds('2026-01-01T00:00:00Z', null)).toBeNull();
		expect(deploySeconds('2026-01-01T00:01:00Z', '2026-01-01T00:00:00Z')).toBeNull();
		expect(splitDuration(65)).toEqual({ minutes: 1, seconds: 5 });
	});
	it('turns a site into form values', () => {
		const site: SiteView = {
			id: 's',
			name: 'S',
			domains: ['a.test', 'xn--iek-1lab.com'],
			readable: ['a.test', 'çiçek.com'],
			kind: 'static',
			upstream: '',
			appId: '',
			appName: '',
			container: '',
			containerPort: '',
			unreachable: false,
			tls: 'none',
			spa: true,
			upstreamVerify: null,
			enabled: true,
			revision: 'r1',
			closed: false,
			unguarded: false
		};
		expect(valuesOf(site)).toMatchObject({ domains: 'a.test\nçiçek.com', tls: false, spa: true });
	});

	it('opens a site at its first real domain, with the scheme it is served on', () => {
		const site = { domains: ['*.a.test', 'a.test', 'b.test'], tls: 'auto', enabled: true } as const;
		const of = (o: object) => siteUrl({ ...site, domains: [...site.domains], ...o });
		expect(of({})).toBe('https://a.test');
		expect(of({ tls: 'none' })).toBe('http://a.test');
		expect(of({ enabled: false })).toBeNull();
		expect(of({ domains: ['*.a.test'] })).toBeNull();
	});
});

describe('the certificate of an https upstream', () => {
	it('is checked by default unless the address is local', () => {
		expect(upstreamVerifiedByDefault('https://shop.example.com:443')).toBe(true);
		expect(upstreamVerifiedByDefault('https://10.example.com:443')).toBe(true);
		expect(upstreamVerifiedByDefault('https://192.168.1.10:8006')).toBe(false);
		expect(upstreamVerifiedByDefault('https://172.32.0.1:443')).toBe(true);
		expect(upstreamVerifiedByDefault('https://100.64.0.7:443')).toBe(false);
		expect(upstreamVerifiedByDefault('https://localhost:8443')).toBe(false);
		expect(upstreamVerifiedByDefault('https://203.0.113.9:8443')).toBe(true);
		expect(upstreamVerifiedByDefault('127.0.0.1:3000')).toBe(true);
	});
	it('tells local addresses from names that look like them', () => {
		expect(isLocalAddress('10.0.0.5')).toBe(true);
		expect(isLocalAddress('10.0.0')).toBe(false);
		expect(isLocalAddress('10.0.0.256')).toBe(false);
		expect(isLocalAddress('192.168.example.com')).toBe(false);
		expect(isLocalAddress('169.254.1.1')).toBe(true);
	});
});
