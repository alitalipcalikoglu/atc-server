import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dir = vi.hoisted(() => {
	const d = `${process.env.TMPDIR ?? '/tmp'}/atc-runtimes-${process.pid}-${Date.now()}`;
	process.env.ATC_RUNTIMES_DIR = d;
	return d;
});
// the background worker needs systemd; what it runs is the same
const ran = vi.hoisted(() => [] as string[][]);
vi.mock('../worker.ts', () => ({
	asWorker: (cmd: string, args: string[]) => {
		ran.push([cmd, ...args]);
		return { cmd, args };
	}
}));

// what gpgv says is tried on real lists in node-signature.test.ts
type Signer = (...a: unknown[]) => Promise<{ key: string; signer: string }>;
const signed = vi.hoisted(() => {
	const by: Signer = () => Promise.resolve({ key: 'KEY', signer: 'Somebody <some@body.example>' });
	return { by, asked: [] as unknown[][] };
});
vi.mock('../node-signature.ts', () => ({
	signedBy: (...a: unknown[]) => {
		signed.asked.push(a);
		return signed.by(...a);
	}
}));

// packages are not asked about on the machine the tests run on
const ensured = vi.hoisted(() => [] as string[]);
vi.mock('./remote-disks.ts', () => ({
	ensurePackage: (id: string) => {
		ensured.push(id);
		return Promise.reject(new Error('no package manager here'));
	}
}));

import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { callOp } from './op-call.ts';
import { ownRuntimes, runtimePath } from './runtime.ts';

const V = 'v24.1.0';
const FILE = `node-${V}-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.xz`;
let archive: Buffer;
let sums: string;
let body: () => BodyInit;
let signature: () => Response;
let downloads = 0;

beforeAll(() => {
	const src = mkdtempSync(join(tmpdir(), 'atc-node-'));
	mkdirSync(join(src, 'node', 'bin'), { recursive: true });
	writeFileSync(join(src, 'node', 'bin', 'node'), `#!/bin/sh\necho ${V}\n`, { mode: 0o755 });
	execFileSync('tar', ['-cJf', join(src, 'a.tar.xz'), '-C', src, 'node']);
	archive = readFileSync(join(src, 'a.tar.xz'));
});
beforeEach(() => {
	sums = `${'0'.repeat(64)}  other.tar.gz\n${createHash('sha256').update(archive).digest('hex')}  ${FILE}\n`;
	body = () => new Uint8Array(archive);
	signature = () => new Response(new Uint8Array([1, 2, 3]));
	signed.by = () => Promise.resolve({ key: 'KEY', signer: 'Somebody <some@body.example>' });
	signed.asked.length = 0;
	downloads = 0;
	ran.length = 0;
	vi.stubGlobal('fetch', (url: string) => {
		if (url.endsWith('.tar.xz')) downloads++;
		return Promise.resolve(
			url.endsWith('SHASUMS256.txt')
				? new Response(sums)
				: url.endsWith('SHASUMS256.txt.sig')
					? signature()
					: url.endsWith('index.json')
						? Response.json([{ version: V, lts: 'Krypton' }])
						: new Response(body(), { headers: { 'content-length': String(archive.length) } })
		);
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

describe('node versions', () => {
	it('a file that is not the published one is not installed and not left behind', async () => {
		body = () => new Uint8Array(Buffer.concat([archive, Buffer.from('tampered')]));
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow(/checksum mismatch/);
		expect(readdirSync(dir)).toEqual([]);
	});

	it('a download that breaks off leaves nothing behind', async () => {
		body = () =>
			new ReadableStream({
				start: (c) => c.enqueue(new Uint8Array(archive.subarray(0, 20))),
				pull: (c) => c.error(new Error('connection lost'))
			});
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow();
		expect(readdirSync(dir)).toEqual([]);
	});

	it('installs, lists, does not download twice and removes', async () => {
		const seen: string[] = [];
		const said: string[] = [];
		const r = await callOp('runtime.install', { version: V }, (e, d) =>
			e === 'log'
				? said.push((d as { line: string }).line)
				: seen.push((d as { phase: string }).phase)
		);
		expect(r.path).toBe(runtimePath(V));
		expect([...new Set(seen)]).toEqual(['checksums', 'download', 'extract']);
		// who signed the list of sums is in the log of the job, without an address
		expect(said).toEqual(['-- the list of sums is signed by Somebody (KEY)']);
		expect(signed.asked).toEqual([[V, Buffer.from(sums), Buffer.from([1, 2, 3])]]);
		// the program that checks is asked for first; that it could not be installed is said by the
		// check itself, not by a failed installation of a package
		expect(ensured).toContain('gpgv');
		expect(readdirSync(dir)).toHaveLength(1);
		vi.stubGlobal('fetch', () => Promise.reject(new Error('no second download')));
		expect((await callOp('runtime.install', { version: V })).bin).toBe(r.bin);
		expect((await callOp('runtime.list', {})).runtimes.map((x) => x.version)).toEqual([V]);
		await callOp('runtime.remove', { version: V });
		expect(existsSync(r.path)).toBe(false);
	});

	// regression: the list of sums came from where the archive comes from; whoever answered
	// there could name the sum of an archive of their own
	it("a list of sums Node's release team did not sign is not used: no archive is asked for", async () => {
		const detail = { reason: 'signature', why: 'unknown_key', version: V, key: 'ABCD' };
		signed.by = () => Promise.reject(new AgentError('exec_failed', 'unknown key', detail));
		await expect(callOp('runtime.install', { version: V })).rejects.toMatchObject({ detail });
		expect(downloads).toBe(0);
		expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
	});

	it('a release without a signature is asked about as one, and a list too long is not read', async () => {
		signature = () => new Response(null, { status: 404 });
		await callOp('runtime.install', { version: V });
		expect(signed.asked[0]?.[2]).toBeNull();
		await callOp('runtime.remove', { version: V });
		signature = () => new Response(new Uint8Array(64 * 1024 + 1));
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow(/larger than/);
		signature = () => new Response('', { status: 503 });
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow(/HTTP 503/);
		expect(downloads).toBe(1);
	});

	// regression: Node's archives name an ordinary account as the owner of their files, and tar
	// run by root kept it: that account owned the program root runs
	it('unpacks without the owner the archive names', async () => {
		await callOp('runtime.install', { version: V });
		const tar = ran.find((c) => c[0] === 'tar');
		expect(tar).toContain('--no-same-owner');
	});

	it("gives a Node folder that is somebody else's to the owner it should have", async () => {
		const base = mkdtempSync(join(tmpdir(), 'atc-own-'));
		for (const name of ['node-v1.2.3-linux-x64', 'node-v4.5.6-linux-x64', 'something-else'])
			mkdirSync(join(base, name, 'bin'), { recursive: true });
		writeFileSync(join(base, 'node-v1.2.3-linux-x64', 'bin', 'node'), '');
		const mine = process.getuid!();
		const given: [string, number][] = [];
		const chown = (d: string, to: number) => Promise.resolve(void given.push([d, to]));
		// already the wanted owner's: nothing to do
		expect(await ownRuntimes([base], { owner: mine, chown })).toEqual([]);
		// another owner is wanted: every Node folder changes hands, nothing else in the folder does
		const changed = await ownRuntimes([base, join(base, 'missing')], { owner: mine + 1, chown });
		expect(changed.sort()).toEqual([
			join(base, 'node-v1.2.3-linux-x64'),
			join(base, 'node-v4.5.6-linux-x64')
		]);
		expect(given.every(([, to]) => to === mine + 1)).toBe(true);
		// without root (and without a stand-in) nothing is tried
		if (mine !== 0) expect(await ownRuntimes([base])).toEqual([]);
	});

	// regression: a power cut right after the installation left the name of the program and nothing in
	// it; the version counted as installed for ever and no app of it started
	it('a version whose program does not run is installed again', async () => {
		const dest = runtimePath(V);
		mkdirSync(join(dest, 'bin'), { recursive: true });
		writeFileSync(join(dest, 'bin', 'node'), '', { mode: 0o755 });
		await callOp('runtime.install', { version: V });
		expect(downloads).toBe(1);
		expect(readFileSync(join(dest, 'bin', 'node'), 'utf8')).toContain('echo');
		expect(readdirSync(dir)).toHaveLength(1);
	});

	// regression: two apps deployed together on a version the server did not have yet wrote the
	// same download and removed each other's folder
	it('two installations of one version wait for each other and download once', async () => {
		const [a, b] = await Promise.all([
			callOp('runtime.install', { version: V }),
			callOp('runtime.install', { version: V })
		]);
		expect(a.bin).toBe(b.bin);
		expect(downloads).toBe(1);
		expect(readdirSync(dir)).toEqual([
			`node-${V}-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}`
		]);
	});

	// regression: an unpacking cut short stayed, was listed as a version and could not be removed
	it('an archive that does not unpack leaves nothing behind', async () => {
		const broken = Buffer.from('not an archive');
		body = () => new Uint8Array(broken);
		sums = `${createHash('sha256').update(broken).digest('hex')}  ${FILE}\n`;
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow();
		expect(readdirSync(dir)).toEqual([]);
	});

	it('a folder still being unpacked is not a version, and removing the version takes it along', async () => {
		const dest = runtimePath(V);
		mkdirSync(join(`${dest}.staging`, 'bin'), { recursive: true });
		writeFileSync(join(`${dest}.staging`, 'bin', 'node'), '');
		writeFileSync(join(dir, `.${FILE}.part`), 'half');
		expect((await callOp('runtime.list', {})).runtimes).toEqual([]);
		await callOp('runtime.remove', { version: V });
		expect(readdirSync(dir)).toEqual([]);
	});
});
