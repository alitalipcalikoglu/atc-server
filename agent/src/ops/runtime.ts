// Per-app Node runtimes under /opt/atc-server/runtimes, downloaded from nodejs.org with SHA-256 verification.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { defineOp, type OpContext } from './registry.ts';
import { exec } from '../exec.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { satisfies } from '../../../src/lib/shared/node-range.ts';

export const RUNTIMES_DIR = process.env.ATC_RUNTIMES_DIR ?? '/opt/atc-server/runtimes';
const DIST = 'https://nodejs.org/dist';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

export const runtimePath = (version: string) => join(RUNTIMES_DIR, `node-${version}-linux-${arch}`);

defineOp('runtime.list', async () => {
	const names = await readdir(RUNTIMES_DIR).catch(() => [] as string[]);
	const runtimes = [];
	for (const n of names) {
		const m = /^node-(v\d+\.\d+\.\d+)-linux-/.exec(n);
		if (!m) continue;
		const bin = join(RUNTIMES_DIR, n, 'bin', 'node');
		if (await stat(bin).catch(() => null))
			runtimes.push({ version: m[1]!, path: join(RUNTIMES_DIR, n), bin });
	}
	return {
		runtimes: runtimes.sort((a, b) =>
			b.version.localeCompare(a.version, undefined, { numeric: true })
		)
	};
});

export function findSum(shasums: string, file: string): string | null {
	for (const line of shasums.split('\n')) {
		const [sum, name] = line.trim().split(/\s+/);
		if (name === file && sum) return sum;
	}
	return null;
}

defineOp('runtime.install', async ({ version }, ctx: OpContext) => {
	const dest = runtimePath(version);
	if (await stat(join(dest, 'bin', 'node')).catch(() => null))
		return { ok: true as const, path: dest, bin: join(dest, 'bin', 'node') };
	await mkdir(RUNTIMES_DIR, { recursive: true, mode: 0o755 });
	const file = `node-${version}-linux-${arch}.tar.xz`;
	ctx.emit('progress', { phase: 'checksums', pct: 0 });
	const sums = await fetch(`${DIST}/${version}/SHASUMS256.txt`, {
		signal: AbortSignal.timeout(30_000)
	});
	if (!sums.ok) throw new AgentError('exec_failed', `SHASUMS256.txt: HTTP ${sums.status}`);
	const expected = findSum(await sums.text(), file);
	if (!expected) throw new AgentError('not_found', `${file} is not in SHASUMS256.txt`);
	const tmp = join(RUNTIMES_DIR, `.${file}.part`);
	const res = await fetch(`${DIST}/${version}/${file}`, { signal: ctx.signal });
	if (!res.ok || !res.body) throw new AgentError('exec_failed', `${file}: HTTP ${res.status}`);
	const total = Number(res.headers.get('content-length') ?? 0);
	const hash = createHash('sha256');
	let got = 0;
	let lastPct = -1;
	const counter = new (await import('node:stream')).Transform({
		transform(chunk: Buffer, _enc, cb) {
			hash.update(chunk);
			got += chunk.length;
			const pct = total ? Math.floor((got / total) * 100) : 0;
			if (pct !== lastPct) {
				lastPct = pct;
				ctx.emit('progress', { phase: 'download', pct });
			}
			cb(null, chunk);
		}
	});
	await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(tmp));
	if (hash.digest('hex') !== expected) {
		await rm(tmp, { force: true });
		throw new AgentError('exec_failed', `${file}: SHA-256 mismatch`);
	}
	ctx.emit('progress', { phase: 'extract', pct: 100 });
	const staging = `${dest}.staging`;
	await rm(staging, { recursive: true, force: true });
	await mkdir(staging, { recursive: true });
	await exec('tar', ['-xJf', tmp, '-C', staging, '--strip-components=1'], {
		timeoutMs: 300_000,
		worker: true
	});
	await rm(tmp, { force: true });
	await rename(staging, dest);
	await chmod(dest, 0o755);
	return { ok: true as const, path: dest, bin: join(dest, 'bin', 'node') };
});

defineOp('runtime.remove', async ({ version }) => {
	await rm(runtimePath(version), { recursive: true, force: true });
	return { ok: true as const };
});

export { satisfies };

type DistEntry = { version: string; lts: string | false };
let distCache: { at: number; list: DistEntry[] } | null = null;

defineOp('runtime.resolve', async ({ range }) => {
	if (!distCache || Date.now() - distCache.at > 3600_000) {
		const r = await fetch(`${DIST}/index.json`, { signal: AbortSignal.timeout(30_000) });
		if (!r.ok) throw new AgentError('exec_failed', `nodejs.org index: HTTP ${r.status}`);
		distCache = { at: Date.now(), list: (await r.json()) as DistEntry[] };
	}
	const list = distCache.list.filter((e) => satisfies(e.version, range));
	const lts = list.find((e) => e.lts !== false);
	return { version: list[0]?.version ?? null, lts: lts?.version ?? null };
});

export async function readEngines(dir: string): Promise<string | null> {
	try {
		const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
			engines?: { node?: string };
		};
		return pkg.engines?.node ?? null;
	} catch {
		return null;
	}
}
