import { spawn, type ChildProcess } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'static-server-'));
let port = 0;
let server: ChildProcess;

type Answer = { status: number; body: string; headers: Record<string, unknown> };
/** The path goes out as written: fetch() would clean up "..". */
const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
	new Promise<Answer>((done, fail) => {
		const req = request({ host: '127.0.0.1', port, path, headers, method }, (res) => {
			let body = '';
			res.on('data', (d) => (body += String(d)));
			res.on('end', () => done({ status: res.statusCode!, body, headers: res.headers }));
		});
		req.on('error', fail);
		req.end();
	});

beforeAll(async () => {
	mkdirSync(join(dir, 'dist/blog'), { recursive: true });
	writeFileSync(join(dir, 'secret.txt'), 'secret');
	writeFileSync(join(dir, 'dist/index.html'), 'home');
	writeFileSync(join(dir, 'dist/about.html'), 'about');
	writeFileSync(join(dir, 'dist/blog/index.html'), 'blog');
	writeFileSync(join(dir, 'dist/app.js'), '0123456789');
	writeFileSync(join(dir, 'dist/.env'), 'secret');
	writeFileSync(join(dir, 'dist/.env.local'), 'secret');
	mkdirSync(join(dir, 'dist/assets'));
	writeFileSync(join(dir, 'dist/assets/.npmrc'), 'secret');
	mkdirSync(join(dir, 'dist/.well-known'));
	writeFileSync(join(dir, 'dist/.well-known/security.txt'), 'contact');
	writeFileSync(join(dir, 'dist/.well-known/.hidden'), 'secret');
	mkdirSync(join(dir, 'dist/blog/.well-known'));
	writeFileSync(join(dir, 'dist/blog/.well-known/security.txt'), 'secret');
	symlinkSync(join(dir, 'secret.txt'), join(dir, 'dist/link.txt'));
	// larger than what the socket and the stream hold at once: its reading is still going on when
	// the visitor leaves
	writeFileSync(join(dir, 'dist/big.bin'), Buffer.alloc(64 * 1024 * 1024));
	port = await new Promise<number>((done) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const { port: free } = s.address() as AddressInfo;
			s.close(() => done(free));
		});
	});
	server = spawn(process.execPath, [resolve('install/static-server.mjs'), 'dist'], {
		cwd: dir,
		env: { PORT: String(port) }
	});
	await vi.waitFor(() => get('/'), { timeout: 10_000, interval: 100 });
}, 15_000);
afterAll(() => {
	server.kill();
	rmSync(dir, { recursive: true, force: true });
});

describe('static-server.mjs', () => {
	it('serves files, folders and pages without their ending', async () => {
		expect((await get('/app.js')).headers['content-type']).toContain('text/javascript');
		expect((await get('/blog/')).body).toBe('blog');
		expect((await get('/about')).body).toBe('about');
		expect((await get('/blog?a=1')).headers.location).toBe('/blog/?a=1');
		expect(String((await get('//blog')).headers.location)).not.toMatch(/^\/\//);
	});
	// audit 2026-12-23: a download given up half way left its file open until the process ended
	it('closes the file of a download the visitor gave up', async () => {
		const open = () =>
			readdirSync(`/proc/${server.pid}/fd`).filter((fd) => {
				try {
					return readlinkSync(`/proc/${server.pid}/fd/${fd}`).endsWith('/big.bin');
				} catch {
					return false;
				}
			}).length;
		for (let i = 0; i < 5; i++)
			await new Promise<void>((done) => {
				const req = request({ host: '127.0.0.1', port, path: '/big.bin' }, (res) => {
					res.once('data', () => {
						req.destroy();
						done();
					});
				});
				req.end();
			});
		await vi.waitFor(() => expect(open()).toBe(0), { timeout: 5000, interval: 50 });
	});

	it('never leaves the folder and never shows hidden files', async () => {
		for (const path of [
			'/../secret.txt',
			'/%2e%2e/secret.txt',
			'/..%2fsecret.txt',
			'/link.txt',
			'/.env',
			'/.env.local',
			'/assets/.npmrc',
			'/.well-known/.hidden'
		])
			expect(await get(path), path).toMatchObject({ status: 404 });
		// the folder of well-known addresses, at the top only
		expect(await get('/.well-known/security.txt')).toMatchObject({ status: 200, body: 'contact' });
		expect((await get('/blog/.well-known/security.txt')).status).toBe(404);
	});
	it('answers parts, repeats and other methods', async () => {
		const part = await get('/app.js', { range: 'bytes=2-4' });
		expect(part).toMatchObject({ status: 206, body: '234' });
		const { etag } = (await get('/app.js')).headers;
		expect((await get('/app.js', { 'if-none-match': String(etag) })).status).toBe(304);
		expect((await get('/', {}, 'POST')).status).toBe(405);
	});
	it('gives unknown addresses to the router, or to 404.html when there is one', async () => {
		expect(await get('/some/route')).toMatchObject({ status: 200, body: 'home' });
		expect((await get('/missing.png')).status).toBe(404);
		writeFileSync(join(dir, 'dist/404.html'), 'not here');
		expect(await get('/some/route')).toMatchObject({ status: 404, body: 'not here' });
	});
});
