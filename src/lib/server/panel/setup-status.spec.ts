import { describe, expect, it } from 'vitest';
import { CERT_RECHECK_MS, recheckCert } from './setup-status.js';

describe('recheckCert', () => {
	const waiting = { kind: 'renewal_due', notAfter: null };
	// regression: the home card said "Sertifika bekleniyor" for minutes after Caddy had the
	// certificate, from the answer cached while the panel restarted for its new domain
	it('asks Caddy again when a certificate is still missing from an older answer', () => {
		expect(recheckCert(waiting, 0, CERT_RECHECK_MS)).toBe(true);
		expect(recheckCert(waiting, 0, CERT_RECHECK_MS - 1)).toBe(false);
	});

	it('trusts the cache for a certificate it has, or when nothing is cached', () => {
		const valid = { kind: 'valid', notAfter: '2027-03-01T00:00:00Z' };
		expect(recheckCert(valid, 0, 10 * CERT_RECHECK_MS)).toBe(false);
		const soon = { kind: 'renewal_due', notAfter: '2027-01-01T00:00:00Z' };
		expect(recheckCert(soon, 0, 10 * CERT_RECHECK_MS)).toBe(false);
		expect(recheckCert(waiting, null, 10 * CERT_RECHECK_MS)).toBe(false);
	});
});
