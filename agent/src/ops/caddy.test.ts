import { describe, expect, it } from 'vitest';
import { parseCert, parseLoadError } from './caddy.ts';

describe('caddy helpers', () => {
	it('extracts the error message from a /load failure', () => {
		expect(parseLoadError('{"error":"loading config: bad"}')).toBe('loading config: bad');
		expect(parseLoadError('plain text')).toBe('plain text');
	});
	it('parses a certificate (self-signed test fixture)', () => {
		const c = parseCert(SAMPLE_PEM, '/x/example.test.crt');
		expect(c).toMatchObject({
			domain: 'example.test',
			issuer: 'ATC Test',
			sans: ['example.test', 'www.example.test'],
			path: '/x/example.test.crt'
		});
		expect(Date.parse(c.notAfter)).toBeGreaterThan(Date.parse(c.notBefore));
	});
});

// Self-signed certificate for "example.test", generated for this test only.
const SAMPLE_PEM = `-----BEGIN CERTIFICATE-----
MIIB1DCCAXqgAwIBAgIUW3xvHFOPCyl9HrDrM5UjH9fvjlUwCgYIKoZIzj0EAwIw
KjEVMBMGA1UEAwwMZXhhbXBsZS50ZXN0MREwDwYDVQQKDAhBVEMgVGVzdDAeFw0y
NjEyMTQxNDA0NDJaFw0zNjEyMTExNDA0NDJaMCoxFTATBgNVBAMMDGV4YW1wbGUu
dGVzdDERMA8GA1UECgwIQVRDIFRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AAQfWVivkFQB2YDHRmEUWNOHIelYK/SIs6wE60P9+y5w5eNJDnACyZlvOqWWh8DK
doAqBsm3EfaKQm0Wv7ERhjwDo34wfDAdBgNVHQ4EFgQU8TWKA/ik463WHJINOgNJ
zJkih6gwHwYDVR0jBBgwFoAU8TWKA/ik463WHJINOgNJzJkih6gwDwYDVR0TAQH/
BAUwAwEB/zApBgNVHREEIjAgggxleGFtcGxlLnRlc3SCEHd3dy5leGFtcGxlLnRl
c3QwCgYIKoZIzj0EAwIDSAAwRQIhAOmkMZ6XQLvNSq+JGH1vZNYvqMTdzz/rRWDs
fKMAYy0kAiB25J/9WBVTXg7jo5KueQRuvBrAYPXOernZq7megnVJ6Q==
-----END CERTIFICATE-----`;
