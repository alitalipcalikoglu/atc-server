import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import {
	authorityRoot,
	loadConfig,
	parseCert,
	parseLoadError,
	pruneCerts,
	readAuthority,
	stagePart,
	takeConfig,
	withoutLogFiles
} from './caddy.ts';
import { SAMPLE_PEM } from './cert-fixture.ts';

describe('caddy helpers', () => {
	it('extracts the error message from a /load failure', () => {
		expect(parseLoadError('{"error":"loading config: bad"}')).toBe('loading config: bad');
		expect(parseLoadError('plain text')).toBe('plain text');
	});
	// `caddy validate` opens the log files as root, and Caddy then cannot write to them
	it('checks a config without its log files', () => {
		const logs = { default: { exclude: ['x'] }, 'site-a': { writer: { output: 'file' } } };
		expect(JSON.parse(withoutLogFiles(JSON.stringify({ logging: { logs }, apps: {} })))).toEqual({
			logging: { logs: { default: { exclude: ['x'] } } },
			apps: {}
		});
		expect(withoutLogFiles('{"apps":{}}')).toBe('{"apps":{}}');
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

	// regression: the old pairs went before the config that no longer named them was loaded
	it('removes certificate files only when the saved config no longer names them', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'atc-certs-'));
		try {
			const certs = join(dir, 'atc-certs');
			mkdirSync(certs);
			const [old, now] = ['a'.repeat(64), 'b'.repeat(64)];
			for (const name of [`${old}.crt`, `${old}.key`, `${now}.crt`, `${now}.key`, 'own.pem'])
				writeFileSync(join(certs, name), 'x');
			const saved = join(dir, 'atc.json');
			// the load was refused: the file Caddy starts from still names the old pair
			writeFileSync(
				saved,
				JSON.stringify({ load_files: [{ certificate: join(certs, `${old}.crt`) }] })
			);
			await expect(pruneCerts([now], certs, saved)).rejects.toThrow(/still names/);
			expect(readdirSync(certs)).toHaveLength(5);
			writeFileSync(
				saved,
				JSON.stringify({ load_files: [{ certificate: join(certs, `${now}.crt`) }] })
			);
			expect(await pruneCerts([now], certs, saved)).toBe(2);
			expect(readdirSync(certs).sort()).toEqual([`${now}.crt`, `${now}.key`, 'own.pem']);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('writes the config only when Caddy took it, and starts a Caddy that is down with it', async () => {
		const made = (over: Partial<Parameters<typeof loadConfig>[1] & object>) => {
			const did: string[] = [];
			const d = {
				request: () => Promise.resolve({ status: 200, body: '' }),
				write: () => Promise.resolve(void did.push('write')),
				running: () => Promise.resolve(true),
				validate: () => Promise.resolve(void did.push('validate')),
				start: () => Promise.resolve(void did.push('start')),
				...over
			};
			return { did, d };
		};
		const ok = made({});
		expect(await loadConfig({}, ok.d)).toEqual([]);
		expect(ok.did).toEqual(['write']);
		const refused = made({
			request: () => Promise.resolve({ status: 400, body: '{"error":"bad"}' })
		});
		await expect(loadConfig({}, refused.d)).rejects.toThrow('caddy rejected the config: bad');
		expect(refused.did).toEqual([]);
		// Caddy is down (its file names something that is gone): checked, written, started
		const down = made({
			request: () => Promise.reject(new Error('connect ENOENT')),
			running: () => Promise.resolve(false)
		});
		expect(await loadConfig({}, down.d)).toHaveLength(1);
		expect(down.did).toEqual(['validate', 'write', 'start']);
		// down, and the new config is no good either: the file stays as it is
		const bad = made({
			request: () => Promise.reject(new Error('connect ENOENT')),
			running: () => Promise.resolve(false),
			validate: () => Promise.reject(new Error('caddy rejected the config: x'))
		});
		await expect(loadConfig({}, bad.d)).rejects.toThrow('rejected');
		expect(bad.did).toEqual([]);
		// it runs and its socket did not answer: an error, nothing is restarted over it
		const deaf = made({ request: () => Promise.reject(new Error('caddy admin timeout')) });
		await expect(loadConfig({}, deaf.d)).rejects.toThrow('timeout');
		expect(deaf.did).toEqual([]);
	});

	// regression: every site is one config and one message holds 1 MiB
	it('puts a config handed over in pieces together, once and in order', () => {
		const id = 'a'.repeat(16);
		const text = JSON.stringify({ apps: { http: { note: 'x'.repeat(100) } } });
		expect(stagePart(id, 0, text.slice(0, 40), 1000)).toBe(40);
		expect(stagePart(id, 1, text.slice(40), 1000)).toBe(text.length);
		expect(takeConfig(undefined, id, 2000)).toEqual(JSON.parse(text));
		// taken once
		expect(() => takeConfig(undefined, id, 2000)).toThrow(/no longer kept/);
		// a piece out of order, of another config, or of one that waited too long
		stagePart(id, 0, '{', 1000);
		expect(() => stagePart(id, 2, '}', 1000)).toThrow(/in order/);
		expect(() => stagePart('b'.repeat(16), 1, '}', 1000)).toThrow(/in order/);
		expect(() => takeConfig(undefined, id, 1000 + 121_000)).toThrow(/no longer kept/);
		stagePart(id, 0, '{"half":', 1000);
		expect(() => takeConfig(undefined, id, 1000)).toThrow(/no JSON/);
		// given whole, as before
		expect(takeConfig({ a: 1 }, undefined)).toEqual({ a: 1 });
		expect(() => takeConfig(undefined, undefined)).toThrow(/no config/);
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
