import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	certDirName,
	certError,
	OWN_AUTHORITY,
	renewCertificate,
	storedCerts,
	wantsCertificate,
	withoutCertificate,
	type RenewDeps
} from './certs.ts';
import { SAMPLE_PEM } from './cert-fixture.ts';

const HOST = 'example.test';
const config = {
	apps: {
		http: {
			servers: {
				atc: {
					routes: [{ match: [{ host: [HOST, 'other.test'] }] }, { handle: [] }],
					automatic_https: { skip: ['plain.test'] }
				}
			}
		}
	}
};

describe('caddy configuration helpers', () => {
	it('takes one domain out of automatic HTTPS and keeps its route', () => {
		expect(wantsCertificate(config, HOST)).toBe(true);
		const out = withoutCertificate(config, HOST);
		expect(wantsCertificate(out, HOST)).toBe(false);
		expect(wantsCertificate(out, 'other.test')).toBe(true);
		expect(JSON.stringify(out)).toContain('"skip":["plain.test","example.test"]');
		expect(wantsCertificate(config, HOST)).toBe(true);
		expect(wantsCertificate(null, HOST)).toBe(false);
	});
	it('names wildcard directories as Caddy does', () => {
		expect(certDirName('*.a.test')).toBe('wildcard_.a.test');
	});
	it('finds the newest error about the domain in the log', () => {
		const log = [
			'{"level":"error","msg":"x","identifier":"example.test","error":"first"}',
			'{"level":"error","msg":"x","identifier":"else.test","error":"other"}',
			'{"level":"error","msg":"example.test","error":"rateLimited"}',
			'{"level":"info","msg":"example.test"}'
		].join('\n');
		expect(certError(log, HOST)).toEqual({ error: 'rateLimited', gaveUp: false });
		expect(
			certError('{"level":"error","msg":"will retry","error":"[example.test] refused"}', HOST)
		).toEqual({ error: '[example.test] refused', gaveUp: true });
		expect(certError('', HOST)).toBeNull();
	});
});

describe('renewCertificate', () => {
	let dataDir: string;
	let loads: boolean[];
	const dir = () => join(dataDir, 'certificates', 'ca', HOST);
	const put = async (key: string) => {
		await mkdir(dir(), { recursive: true });
		await writeFile(join(dir(), `${HOST}.crt`), SAMPLE_PEM);
		await writeFile(join(dir(), `${HOST}.key`), key);
	};
	const deps = (answers: boolean): RenewDeps => ({
		dataDir,
		request: async (method, _path, body) => {
			if (method === 'GET') return { status: 200, body: JSON.stringify(config) };
			const wants = wantsCertificate(JSON.parse(body!), HOST);
			loads.push(wants);
			// Caddy asks the issuer only when it finds no files
			if (wants && answers && (await readdir(dir()).catch(() => [])).length === 0) await put('new');
			return { status: 200, body: '' };
		},
		lastError: () => Promise.resolve({ error: 'rateLimited', gaveUp: true }),
		emit: () => undefined,
		// long enough to time the test out when a refusal does not end the wait
		waitMs: 60_000,
		pollMs: 10
	});
	beforeEach(async () => {
		dataDir = await mkdtemp(join(tmpdir(), 'certs-'));
		loads = [];
	});
	afterEach(() => rm(dataDir, { recursive: true, force: true }));

	it('replaces the files and leaves no copy of the old key behind', async () => {
		await put('old');
		await renewCertificate(HOST, deps(true));
		expect(await readFile(join(dir(), `${HOST}.key`), 'utf8')).toBe('new');
		expect(loads).toEqual([false, true]);
		expect(await readdir(dataDir)).toEqual(['certificates']);
	});
	it('puts the old certificate back when no new one arrives', async () => {
		await put('old');
		await expect(renewCertificate(HOST, deps(false))).rejects.toThrow(
			'no new certificate: rateLimited'
		);
		expect(await readFile(join(dir(), `${HOST}.key`), 'utf8')).toBe('old');
		expect(loads).toEqual([false, true, false, true]);
		expect(await readdir(dataDir)).toEqual(['certificates']);
	});
	it('refuses a domain that is not served with HTTPS before touching anything', async () => {
		await expect(renewCertificate('plain.test', deps(true))).rejects.toThrow('automatic HTTPS');
		expect(loads).toEqual([]);
	});
});

// HTTPS of the panel under an address: Caddy's own authority signs a certificate for hours and
// renews it itself. Among the certificates of the domains it read as one that is late and unused
describe('the certificates of the domains', () => {
	let root: string;
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'stored-'));
	});
	afterEach(() => rm(root, { recursive: true, force: true }));
	const put = async (issuer: string, name: string, pem = SAMPLE_PEM) => {
		await mkdir(join(root, issuer, name), { recursive: true });
		await writeFile(join(root, issuer, name, `${name}.crt`), pem);
	};

	it('lists what the issuers gave and leaves out what the own authority signed', async () => {
		await put('acme-v02.api.letsencrypt.org-directory', HOST);
		await put('acme-v02.api.letsencrypt.org-directory', 'wildcard_.example.test');
		await put(OWN_AUTHORITY, '203.0.113.7');
		await put('acme.zerossl.com-v2-dv90', 'broken.test', 'not a certificate');
		const certs = await storedCerts(root);
		expect(certs.map((c) => c.id).sort()).toEqual([
			`acme-v02.api.letsencrypt.org-directory/${HOST}`,
			'acme-v02.api.letsencrypt.org-directory/wildcard_.example.test'
		]);
		expect(certs.every((c) => c.domain === HOST)).toBe(true);
		expect(await storedCerts(join(root, 'nowhere'))).toEqual([]);
	});
});
