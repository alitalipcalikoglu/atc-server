// Release files (restic, rclone, Node): a sum is known before the first byte, the asset streams to disk with progress and is thrown away when the sum differs.
import { fetchOut } from './fetch-out.ts';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import type { OpContext } from './ops/registry.ts';
import { textBounded } from './bounded-body.ts';

/** A list of checksums is a line for each file of a release. */
const SUMS_MAX = 1024 * 1024;

/** `amd64` / `arm64`, as Go projects name their assets. */
export function goArch(machine: string): 'amd64' | 'arm64' {
	if (machine === 'x86_64') return 'amd64';
	if (machine === 'aarch64') return 'arm64';
	throw new AgentError('exec_failed', `unsupported architecture ${machine}`);
}

export function findSum(shasums: string, file: string): string | null {
	for (const line of shasums.split('\n')) {
		const m = /^([0-9a-f]{64})\s+\*?(\S+)/.exec(line.trim());
		if (m && m[2] === file) return m[1]!;
	}
	return null;
}

/**
 * Downloads `<base>/<file>` to `target` and checks it against the sum written in this code
 * (`pinned`, by file name). A list fetched from where the file comes from proves only that both
 * came from there (review); it is used for a file that has no sum here.
 */
export async function downloadVerified(
	base: string,
	file: string,
	target: string,
	ctx: Pick<OpContext, 'emit' | 'signal'>,
	pinned: Record<string, string> = {}
): Promise<void> {
	ctx.emit('log', { line: `downloading ${file}` });
	let expected: string | null = pinned[file] ?? null;
	if (!expected) {
		const sums = await fetchOut(`${base}/SHA256SUMS`, { signal: ctx.signal });
		if (!sums.ok) throw new AgentError('exec_failed', `SHA256SUMS: HTTP ${sums.status}`);
		expected = findSum(await textBounded(sums, SUMS_MAX, 'SHA256SUMS'), file);
	}
	if (!expected) throw new AgentError('exec_failed', `${file} missing from SHA256SUMS`);
	await downloadSummed(base, file, target, expected, ctx);
	ctx.emit('log', { line: 'checksum ok' });
}

/** Streams `<base>/<file>` to `target` with progress; a file with another sum does not stay. */
export async function downloadSummed(
	base: string,
	file: string,
	target: string,
	expected: string,
	ctx: Pick<OpContext, 'emit' | 'signal'>
): Promise<void> {
	const res = await fetchOut(`${base}/${file}`, { signal: ctx.signal });
	if (!res.ok || !res.body) throw new AgentError('exec_failed', `${file}: HTTP ${res.status}`);
	const hash = createHash('sha256');
	const total = Number(res.headers.get('content-length') ?? 0);
	let got = 0;
	let lastPct = -1;
	const counter = new Transform({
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
	await pipeline(
		Readable.fromWeb(res.body as never),
		counter,
		createWriteStream(target, { mode: 0o600 })
	);
	const actual = hash.digest('hex');
	if (actual !== expected) {
		await rm(target, { force: true });
		throw new AgentError('exec_failed', `${file}: checksum mismatch`, { expected, actual });
	}
}
