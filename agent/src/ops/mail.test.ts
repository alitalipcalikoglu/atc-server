import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { caddyPair, covers, syncCert, type CertPlaces } from './mail.ts';

const HOST = 'mail.example.test';
const me = { uid: process.getuid!(), gid: process.getgid!() };
let root: string;
let dir: string;
let at: CertPlaces;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'mail-cert-'));
	dir = join(root, 'stack');
	at = { store: join(root, 'store'), loaded: join(root, 'loaded') };
	await mkdir(dir);
	await mkdir(at.loaded);
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** A pair for `names`, signed by an authority of its own, so that it is not a self-signed one. */
async function issue(certFile: string, keyFile: string, names: string, days: number) {
	const f = (n: string) => join(root, n);
	const ssl = (...a: string[]) => execFileSync('openssl', a, { stdio: 'ignore' });
	const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
	ssl('req', '-x509', ...ec, '-keyout', f('ca.key'), '-out', f('ca.crt'), '-subj', '/CN=Test CA');
	ssl('req', ...ec, '-keyout', keyFile, '-out', f('req'), '-subj', '/CN=x');
	await writeFile(f('ext'), `subjectAltName=${names}`);
	// prettier-ignore
	ssl('x509', '-req', '-in', f('req'), '-CA', f('ca.crt'), '-CAkey', f('ca.key'), '-CAcreateserial',
		'-days', String(days), '-extfile', f('ext'), '-out', certFile);
}
async function stored(name: string, names: string, days: number, issuer = 'acme') {
	const d = join(at.store, issuer, name);
	await mkdir(d, { recursive: true });
	await issue(join(d, `${name}.crt`), join(d, `${name}.key`), names, days);
	return readFile(join(d, `${name}.crt`), 'utf8');
}
const inPlace = () => readFile(join(dir, 'certs', 'fullchain.pem'), 'utf8');

describe('the certificate of the mail server', () => {
	it('signs one itself while Caddy has none, and keeps it the next time', async () => {
		const first = await syncCert(dir, HOST, at, me);
		expect(first).toMatchObject({ source: 'self', changed: true });
		const cert = await inPlace();
		expect(covers(cert, HOST)).not.toBeNull();
		const key = await readFile(join(dir, 'certs', 'privkey.pem'), 'utf8');
		expect(
			new X509Certificate(cert).checkPrivateKey((await import('node:crypto')).createPrivateKey(key))
		).toBe(true);
		expect((await stat(join(dir, 'certs', 'privkey.pem'))).mode & 0o777).toBe(0o600);
		// a new one every hour would reload the mail server every hour
		expect(await syncCert(dir, HOST, at, me)).toMatchObject({ source: 'self', changed: false });
		// another name of the mail server needs another one
		expect(await syncCert(dir, 'mx.example.test', at, me)).toMatchObject({ changed: true });
	});

	it('takes the one Caddy got as soon as it is there', async () => {
		await syncCert(dir, HOST, at, me);
		const cert = await stored(HOST, `DNS:${HOST}`, 60);
		expect(await syncCert(dir, HOST, at, me)).toMatchObject({ source: 'authority', changed: true });
		expect(await inPlace()).toBe(cert);
		expect(await syncCert(dir, HOST, at, me)).toMatchObject({ changed: false });
	});

	it('keeps a good certificate when Caddy no longer has it', async () => {
		await stored(HOST, `DNS:${HOST}`, 60);
		await syncCert(dir, HOST, at, me);
		await rm(at.store, { recursive: true });
		expect(await syncCert(dir, HOST, at, me)).toMatchObject({
			source: 'authority',
			changed: false
		});
	});

	it('takes the longest lasting one for the name, a wildcard the panel brought too', async () => {
		await stored(HOST, `DNS:${HOST}`, 10);
		await stored('else.example.test', 'DNS:else.example.test', 300);
		const pair = ['a'.repeat(64)].map((n) => join(at.loaded, n))[0];
		await issue(`${pair}.crt`, `${pair}.key`, 'DNS:*.example.test', 80);
		expect((await caddyPair(HOST, at))?.cert).toBe(await readFile(`${pair}.crt`, 'utf8'));
	});

	it("does not take one of Caddy's own authority", async () => {
		await stored(HOST, `DNS:${HOST}`, 60, 'local');
		expect(await caddyPair(HOST, at)).toBeNull();
	});

	it('refuses a certificate folder that leads elsewhere', async () => {
		await mkdir(join(root, 'elsewhere'));
		await symlink(join(root, 'elsewhere'), join(dir, 'certs'));
		await expect(syncCert(dir, HOST, at, me)).rejects.toThrow('not a folder of its own');
		await expect(syncCert(join(root, 'none'), HOST, at, me)).rejects.toThrow('no such folder');
	});
});
