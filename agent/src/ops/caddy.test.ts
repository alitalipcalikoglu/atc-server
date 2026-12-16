import { describe, expect, it } from 'vitest';
import { parseCert, parseLoadError } from './caddy.ts';
import { SAMPLE_PEM } from './cert-fixture.ts';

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
