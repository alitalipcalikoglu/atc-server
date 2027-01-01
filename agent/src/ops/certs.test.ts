import { tempDir } from '#lib/shared/temp-dir-testing.js';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	certDirName,
	certError,
	OWN_AUTHORITY,
	renewCertificate,
	restoreReplaced,
	storedCerts,
	wantsCertificate,
	withoutCertificate,
	type RenewDeps
} from './certs.ts';
import { withSignal } from '../cancel.ts';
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
	// regression: only `skip` was read; a name whose certificate the panel brings was waited for
	it('knows that Caddy makes no certificate for a name it was told to skip', () => {
		const skipped = structuredClone(config) as typeof config & {
			apps: { http: { servers: { atc: { automatic_https: { skip_certificates?: string[] } } } } };
		};
		skipped.apps.http.servers.atc.automatic_https.skip_certificates = [HOST];
		expect(wantsCertificate(config, HOST)).toBe(true);
		expect(wantsCertificate(skipped, HOST)).toBe(false);
	});
	it('names wildcard directories as Caddy does', () => {
		expect(certDirName('*.a.test')).toBe('wildcard_.a.test');
	});
	it('finds the newest error about the domain in the log', () => {
		const log = [
			'{"level":"error","msg":"x","identifier":"example.test","error":"first"}',
			'{"level":"error","msg":"x","identifier":"else.test","error":"other"}',
			'{"level":"error","msg":"x","identifiers":["example.test","www.example.test"],"error":"rateLimited"}',
			'{"level":"info","msg":"example.test"}'
		].join('\n');
		expect(certError(log, HOST)).toEqual({ error: 'rateLimited', gaveUp: false });
		expect(
			certError('{"level":"error","msg":"will retry","error":"[example.test] refused"}', HOST)
		).toEqual({ error: '[example.test] refused', gaveUp: true });
		expect(certError('', HOST)).toBeNull();
		// regression: a line about a name that contains this one counted as this one's, and
		// the renewal of example.test was given up over a wrong DNS record of shop.example.test
		const others = [
			'{"level":"error","msg":"will retry","error":"[shop.example.test] refused"}',
			'{"level":"error","msg":"x","identifier":"shop.example.test","error":"no such host"}',
			'{"level":"error","msg":"could not get certificate from issuer","identifiers":["my-example.test"],"error":"x"}',
			'{"level":"error","msg":"something about example.test in passing"}'
		].join('\n');
		expect(certError(others, HOST)).toBeNull();
		expect(certError(others, 'shop.example.test')).toEqual({
			error: 'no such host',
			gaveUp: false
		});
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
	beforeEach(() => {
		dataDir = tempDir('certs-');
		loads = [];
	});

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
	// regression: a cancel ended the wait with an error of the log reader, and the site stayed without
	// the certificate it had until the next start of the agent
	it('puts the old certificate back when nobody waits any more', async () => {
		await put('old');
		const gone = new AbortController();
		const d = {
			...deps(false),
			lastError: () => {
				gone.abort();
				return Promise.reject(new Error('cancelled'));
			}
		};
		await withSignal(gone.signal, () =>
			expect(renewCertificate(HOST, d)).rejects.toThrow('cancelled')
		);
		expect(await readFile(join(dir(), `${HOST}.key`), 'utf8')).toBe('old');
		expect(await readdir(dataDir)).toEqual(['certificates']);
	});
	// regression: the renewal put back the config it had read at its start; a site the panel
	// saved in between was gone from the running config
	it('puts back the config of that moment, never one read before another load', async () => {
		await put('old');
		let running: unknown = config;
		const loaded: unknown[] = [];
		const queue: (() => Promise<unknown>)[] = [];
		let busy = false;
		// a turn as the agent's: whoever asks while one runs waits for its end
		const turn = async <T>(fn: () => Promise<T>): Promise<T> => {
			while (busy) await new Promise((r) => setTimeout(r, 1));
			busy = true;
			try {
				return await fn();
			} finally {
				busy = false;
			}
		};
		const panelSaves = {
			apps: { http: { servers: { atc: { routes: [{ match: [{ host: [HOST, 'new.test'] }] }] } } } }
		};
		const d: RenewDeps = {
			...deps(false),
			turn,
			request: (method, _path, body) => {
				if (method === 'GET')
					return Promise.resolve({ status: 200, body: JSON.stringify(running) });
				running = JSON.parse(body!);
				loaded.push(running);
				// the panel saves a site while the first load of the renewal is on its way
				if (loaded.length === 1)
					queue.push(() => turn(() => Promise.resolve(void (running = panelSaves))));
				return Promise.resolve({ status: 200, body: '' });
			}
		};
		const renewal = renewCertificate(HOST, d).catch(() => undefined);
		while (queue.length === 0) await new Promise((r) => setTimeout(r, 1));
		await queue[0]!();
		await renewal;
		expect(JSON.stringify(running)).toContain('new.test');
	});

	it('gives a name its old certificate back when the agent ended while the new one was waited for', async () => {
		const aside = join(dataDir, 'atc-replaced', 'ca', HOST);
		await mkdir(aside, { recursive: true });
		await writeFile(join(aside, `${HOST}.crt`), SAMPLE_PEM);
		await writeFile(join(aside, `${HOST}.key`), 'old');
		// another name got its new certificate before the agent ended: its copy only goes
		const done = join(dataDir, 'atc-replaced', 'ca', 'done.test');
		await mkdir(done, { recursive: true });
		await writeFile(join(done, 'done.test.key'), 'old');
		const fresh = join(dataDir, 'certificates', 'ca', 'done.test');
		await mkdir(fresh, { recursive: true });
		await writeFile(join(fresh, 'done.test.crt'), SAMPLE_PEM);
		await writeFile(join(fresh, 'done.test.key'), 'new');
		let reloads = 0;
		expect(await restoreReplaced(dataDir, () => Promise.resolve(void reloads++))).toEqual([HOST]);
		expect(await readFile(join(dir(), `${HOST}.key`), 'utf8')).toBe('old');
		expect(await readFile(join(fresh, 'done.test.key'), 'utf8')).toBe('new');
		expect(await readdir(dataDir)).toEqual(['certificates']);
		expect(reloads).toBe(1);
		// nothing set aside: nothing to do, Caddy is not touched
		expect(await restoreReplaced(dataDir, () => Promise.resolve(void reloads++))).toEqual([]);
		expect(reloads).toBe(1);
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
	beforeEach(() => {
		root = tempDir('stored-');
	});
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
