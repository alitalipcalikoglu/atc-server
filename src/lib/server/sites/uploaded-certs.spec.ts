import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import {
	addUploadedCert,
	dropEndedCerts,
	listUploadedCerts,
	readPair,
	removeUploadedCert,
	uploadedFor,
	uploadedForCaddy
} from './uploaded-certs.js';
import { testDb } from '#lib/server/db/db-testing.js';

// throw-away pairs made on the spot; nothing here is a real site's key
const dir = mkdtempSync(join(tmpdir(), 'atc-cert-'));
const openssl = (...args: string[]) =>
	execFileSync('openssl', args, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
const file = (name: string) => readFileSync(join(dir, name), 'utf8');
const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];

function selfSigned(name: string, sans: string, days: number) {
	openssl(
		...['req', '-x509', ...EC, '-days', String(days), '-subj', `/CN=${name}`],
		...['-addext', `subjectAltName=${sans}`, '-addext', 'basicConstraints=critical,CA:FALSE'],
		...['-keyout', `${name}.key`, '-out', `${name}.crt`]
	);
	return { cert: file(`${name}.crt`), key: file(`${name}.key`) };
}

let shop: { cert: string; key: string };
let wild: { cert: string; key: string };
let nameless: { cert: string; key: string };
let blog: { cert: string; key: string };
let chain: { leaf: string; ca: string; key: string };
let short: { leaf: string; ca: string; key: string };
beforeAll(() => {
	shop = selfSigned('shop', 'DNS:shop.test,DNS:www.shop.test', 30);
	wild = selfSigned('wild', 'DNS:*.shop.test,DNS:shop.test', 60);
	nameless = selfSigned('nameless', 'IP:10.0.0.1', 30);
	blog = selfSigned('blog', 'DNS:blog.test', 30);
	openssl(
		...['req', '-x509', ...EC, '-days', '90', '-subj', '/O=Test CA'],
		...['-keyout', 'ca.key', '-out', 'ca.crt']
	);
	openssl(
		...['req', '-x509', ...EC, '-days', '30', '-subj', '/CN=leaf', '-CA', 'ca.crt'],
		...['-CAkey', 'ca.key', '-addext', 'subjectAltName=DNS:leaf.test'],
		...['-addext', 'basicConstraints=critical,CA:FALSE', '-keyout', 'leaf.key', '-out', 'leaf.crt']
	);
	chain = { leaf: file('leaf.crt'), ca: file('ca.crt'), key: file('leaf.key') };
	// an issuer valid for a day, whose site certificate runs for a month
	openssl(
		...['req', '-x509', ...EC, '-days', '1', '-subj', '/O=Short CA'],
		...['-keyout', 'short.key', '-out', 'short.crt']
	);
	openssl(
		...['req', '-x509', ...EC, '-days', '30', '-subj', '/CN=leaf2', '-CA', 'short.crt'],
		...['-CAkey', 'short.key', '-addext', 'subjectAltName=DNS:leaf2.test'],
		...[
			'-addext',
			'basicConstraints=critical,CA:FALSE',
			'-keyout',
			'leaf2.key',
			'-out',
			'leaf2.crt'
		]
	);
	short = { leaf: file('leaf2.crt'), ca: file('short.crt'), key: file('leaf2.key') };
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let db: Db;
beforeEach(() => {
	db = testDb();
});
const problem = (cert: string, key: string, now?: Date): unknown => {
	try {
		return readPair(cert, key, now).names;
	} catch (e) {
		return (e as { problem: string }).problem;
	}
};

describe('readPair', () => {
	it('reads the names, the dates and the issuer of a pair', () => {
		const p = readPair(shop.cert, shop.key);
		expect(p.names).toEqual(['shop.test', 'www.shop.test']);
		expect(p.fingerprint).toMatch(/^[a-f0-9]{64}$/);
		expect(Date.parse(p.notAfter)).toBeGreaterThan(Date.now());
	});

	it('puts the chain in the order a server sends it, however it was pasted', () => {
		const p = readPair(`${chain.ca}\n${chain.leaf}`, chain.key);
		expect(p.names).toEqual(['leaf.test']);
		expect(p.issuer).toBe('Test CA');
		expect(p.cert.indexOf(chain.leaf.trim())).toBe(0);
		expect(p.cert.match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
	});

	it('says what is wrong with a pair that cannot be served', () => {
		expect(problem('hello', shop.key)).toBe('cert');
		expect(problem(shop.cert, 'hello')).toBe('key');
		expect(problem(shop.cert, '-----BEGIN ENCRYPTED PRIVATE KEY-----')).toBe('key_encrypted');
		expect(problem(shop.cert, wild.key)).toBe('mismatch');
		expect(problem(nameless.cert, nameless.key)).toBe('names');
		expect(problem(`${shop.cert}\n${chain.ca}`, shop.key)).toBe('chain');
		expect(problem(shop.cert, shop.key, new Date(Date.now() + 40 * 86_400_000))).toBe('expired');
		expect(problem(shop.cert, shop.key, new Date(Date.now() - 3 * 86_400_000))).toBe('not_yet');
	});

	// regression: only the site's own certificate was checked for its dates, and the chain only by
	// names; a chain with an expired issuer was taken and every browser refused the site
	it('refuses a chain whose issuer is out of date', () => {
		const pair = `${short.leaf}\n${short.ca}`;
		expect(problem(pair, short.key)).toEqual(['leaf2.test']);
		expect(problem(pair, short.key, new Date(Date.now() + 2 * 86_400_000))).toBe('chain_expired');
	});
});

describe('uploaded certificates', () => {
	it('keeps the key encrypted and serves the names until the end', async () => {
		const apply = vi.fn().mockResolvedValue(undefined);
		await addUploadedCert(shop, apply, db);
		expect(apply).toHaveBeenCalledOnce();
		expect(JSON.stringify(listUploadedCerts(db))).not.toContain('PRIVATE KEY');
		expect(uploadedForCaddy(db)[0]?.key).toContain('PRIVATE KEY');
		expect(uploadedFor(db)('www.shop.test')).toBe(true);
		expect(uploadedFor(db)('blog.shop.test')).toBe(false);
		const later = new Date(Date.now() + 30.1 * 86_400_000);
		expect(uploadedFor(db, later)('shop.test')).toBe(false);
		expect(uploadedForCaddy(db, later)).toEqual([]);
		// the names go back to automatic HTTPS with one reload, soon after the end
		expect(await dropEndedCerts(apply, 6, db, later)).toBe(true);
		expect(await dropEndedCerts(apply, 6, db, new Date())).toBe(false);
	});

	it('a new one replaces those whose names it covers; a refused change is taken back', async () => {
		const apply = vi.fn().mockResolvedValue(undefined);
		await addUploadedCert(shop, apply, db);
		const [first] = listUploadedCerts(db);
		const refuse = vi.fn().mockRejectedValueOnce(new Error('caddy says no')).mockResolvedValue(0);
		await expect(addUploadedCert(wild, refuse, db)).rejects.toThrow('caddy says no');
		expect(listUploadedCerts(db)).toEqual([first]);
		expect(refuse).toHaveBeenCalledTimes(2);
		await addUploadedCert(wild, apply, db);
		expect(listUploadedCerts(db)).toHaveLength(1);
		expect(uploadedFor(db)('blog.shop.test')).toBe(true);
		await removeUploadedCert(listUploadedCerts(db)[0].fingerprint, apply, db);
		expect(listUploadedCerts(db)).toEqual([]);
	});

	// regression: a refused change put the whole table back, and took away a certificate another admin
	// added while Caddy was still busy with it
	it('takes back only its own rows when Caddy refuses', async () => {
		const apply = vi.fn().mockResolvedValue(undefined);
		await addUploadedCert(shop, apply, db);
		let refuse: (e: Error) => void = () => {};
		// the first load waits and is refused; loading the old state again works
		const slow = vi
			.fn<() => Promise<unknown>>()
			.mockImplementationOnce(() => new Promise((_ok, no: (e: Error) => void) => (refuse = no)))
			.mockResolvedValue(undefined);
		const refused = addUploadedCert(wild, slow, db);
		await vi.waitFor(() => expect(slow).toHaveBeenCalled());
		await addUploadedCert(blog, apply, db);
		refuse(new Error('caddy says no'));
		await expect(refused).rejects.toThrow('caddy says no');
		expect(
			listUploadedCerts(db)
				.flatMap((r) => JSON.parse(r.names) as string[])
				.sort()
		).toEqual(['blog.test', 'shop.test', 'www.shop.test']);
	});
});
