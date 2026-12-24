import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { authorityRoot, parseCert, parseLoadError, readAuthority } from './caddy.ts';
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

	// the panel under an address is signed by Caddy's own authority; its root is handed out so a
	// device can be told to trust it, and nothing but a certificate ever is
	it('hands out the root certificate of the own authority and nothing else from there', async () => {
		expect(authorityRoot('/data')).toBe('/data/pki/authorities/local/root.crt');
		const dir = await mkdtemp(join(tmpdir(), 'atc-authority-'));
		try {
			expect(await readAuthority(join(dir, 'root.crt'))).toBeNull();
			await writeFile(join(dir, 'root.crt'), `# a note\n${SAMPLE_PEM}`);
			const pem = await readAuthority(join(dir, 'root.crt'));
			expect(pem).toMatch(/^-----BEGIN CERTIFICATE-----/);
			expect(pem).not.toContain('a note');
			await writeFile(join(dir, 'root.key'), '-----BEGIN EC PRIVATE KEY-----\nAAAA\n');
			expect(await readAuthority(join(dir, 'root.key'))).toBeNull();
			await writeFile(join(dir, 'big.crt'), SAMPLE_PEM + ' '.repeat(20_000));
			expect(await readAuthority(join(dir, 'big.crt'))).toBeNull();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
