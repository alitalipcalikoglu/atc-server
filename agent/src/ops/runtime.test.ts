import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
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
vi.mock('../worker.ts', () => ({ asWorker: (cmd: string, args: string[]) => ({ cmd, args }) }));

import { callOp } from './op-call.ts';
import { findSum, readEngines, runtimePath } from './runtime.ts';

const V = 'v24.1.0';
const FILE = `node-${V}-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.tar.xz`;
let archive: Buffer;
let sums: string;
let body: () => BodyInit;

beforeAll(() => {
	const src = mkdtempSync(join(tmpdir(), 'atc-node-'));
	mkdirSync(join(src, 'node', 'bin'), { recursive: true });
	writeFileSync(join(src, 'node', 'bin', 'node'), '#!/bin/sh\n', { mode: 0o755 });
	execFileSync('tar', ['-cJf', join(src, 'a.tar.xz'), '-C', src, 'node']);
	archive = readFileSync(join(src, 'a.tar.xz'));
});
beforeEach(() => {
	sums = `${'0'.repeat(64)}  other.tar.gz\n${createHash('sha256').update(archive).digest('hex')}  ${FILE}\n`;
	body = () => new Uint8Array(archive);
	vi.stubGlobal('fetch', (url: string) =>
		Promise.resolve(
			url.endsWith('SHASUMS256.txt')
				? new Response(sums)
				: url.endsWith('index.json')
					? Response.json([{ version: V, lts: 'Krypton' }])
					: new Response(body(), { headers: { 'content-length': String(archive.length) } })
		)
	);
});
afterEach(() => vi.unstubAllGlobals());

describe('node versions', () => {
	it('finds the sum of exactly the wanted file', () => {
		expect(findSum('aa  x.tar.xz\nbb  x.tar.xz.asc\n', 'x.tar.xz')).toBe('aa');
		expect(findSum('aa  x.tar.xz\n', 'y')).toBeNull();
	});

	it('a file that is not the published one is not installed and not left behind', async () => {
		body = () => new Uint8Array(Buffer.concat([archive, Buffer.from('tampered')]));
		await expect(callOp('runtime.install', { version: V })).rejects.toThrow(/SHA-256 mismatch/);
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
		const r = await callOp('runtime.install', { version: V }, (_e, d) =>
			seen.push((d as { phase: string }).phase)
		);
		expect(r.path).toBe(runtimePath(V));
		expect([...new Set(seen)]).toEqual(['checksums', 'download', 'extract']);
		expect(readdirSync(dir)).toHaveLength(1);
		vi.stubGlobal('fetch', () => Promise.reject(new Error('no second download')));
		expect((await callOp('runtime.install', { version: V })).bin).toBe(r.bin);
		expect((await callOp('runtime.list', {})).runtimes.map((x) => x.version)).toEqual([V]);
		await callOp('runtime.remove', { version: V });
		expect(existsSync(r.path)).toBe(false);
	});

	it('reads the wanted version of an app, a broken package.json says nothing', async () => {
		const app = mkdtempSync(join(tmpdir(), 'atc-engines-'));
		expect(await readEngines(app)).toBeNull();
		writeFileSync(join(app, 'package.json'), '{broken');
		expect(await readEngines(app)).toBeNull();
		writeFileSync(join(app, 'package.json'), '{"engines":{"node":">=22"}}');
		expect(await readEngines(app)).toBe('>=22');
	});
});
