// Docker's json-file logs, read and emptied without the engine.
//
// The engine keeps the size of the open log file in memory. Truncating the file behind its back makes
// every later `--tail N` request loop forever past the end of the file, at full CPU, until Docker is
// restarted. Emptying therefore punches a hole: the blocks are freed, the size stays the same.
import { open, readdir, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { exec } from './exec.ts';

export type LogRecord = { stream: 'out' | 'err'; line: string; time: string };

const CHUNK = 256 * 1024;
const MAX_READ = 8 * 1024 * 1024;

/** Bytes the file takes on disk: a punched log keeps its apparent size. */
export async function diskSize(path: string): Promise<number> {
	const s = await stat(path).catch(() => null);
	return s ? Math.min(s.size, s.blocks * 512) : 0;
}

async function rotated(path: string): Promise<string[]> {
	const prefix = `${basename(path)}.`;
	const names = await readdir(dirname(path)).catch(() => []);
	return names.filter((n) => n.startsWith(prefix)).map((n) => join(dirname(path), n));
}

/** Empties a container's log and drops its rotated copies; resolves with the bytes freed. */
export async function emptyJsonLog(path: string): Promise<number> {
	const before = await diskSize(path);
	const { size } = await stat(path);
	// the last byte is the newline that ends the last record: with it in place the next record is
	// read on its own and not as the tail of the hole
	if (size > 1)
		await exec('fallocate', ['--punch-hole', '--offset', '0', '--length', String(size - 1), path], {
			timeoutMs: 60_000
		});
	let freed = Math.max(0, before - (await diskSize(path)));
	for (const f of await rotated(path)) {
		freed += await diskSize(f);
		await rm(f, { force: true });
	}
	return freed;
}

/** Records of a piece of log text; holes, cut-off lines and foreign text are skipped. */
export function parseJsonLog(text: string): LogRecord[] {
	const out: LogRecord[] = [];
	let partial = '';
	for (const raw of text.split('\n')) {
		const start = raw.indexOf('{');
		if (start < 0) continue;
		let r: { log?: unknown; stream?: unknown; time?: unknown };
		try {
			r = JSON.parse(raw.slice(start)) as typeof r;
		} catch {
			continue;
		}
		if (typeof r.log !== 'string') continue;
		// the engine splits lines over 16 KiB; only the last piece ends with a newline
		if (!r.log.endsWith('\n')) {
			partial += r.log;
			continue;
		}
		out.push({
			stream: r.stream === 'stderr' ? 'err' : 'out',
			line: (partial + r.log).replace(/\r?\n$/, ''),
			time: typeof r.time === 'string' ? r.time : ''
		});
		partial = '';
	}
	return out;
}

/** The last `count` records, read backwards from the end of the file, then of its rotated copy. */
export async function tailJsonLog(path: string, count: number): Promise<LogRecord[]> {
	let records: LogRecord[] = [];
	for (const file of [path, `${path}.1`]) {
		const fh = await open(file, 'r').catch(() => null);
		if (!fh) continue;
		try {
			let pos = (await fh.stat()).size;
			let buf: Buffer = Buffer.alloc(0);
			let lines = 0;
			// one line more than asked: the first one in the buffer may be cut
			while (pos > 0 && buf.length < MAX_READ && lines <= count - records.length) {
				const size = Math.min(CHUNK, pos);
				const chunk = Buffer.alloc(size);
				const { bytesRead } = await fh.read(chunk, 0, size, pos - size);
				pos -= size;
				const part = chunk.subarray(0, bytesRead);
				// an all-zero chunk is the hole: everything before it is gone too
				if (part.every((b) => b === 0)) break;
				for (const b of part) if (b === 10) lines++;
				buf = Buffer.concat([part, buf]);
			}
			records = [...parseJsonLog(buf.toString('utf8')), ...records];
		} finally {
			await fh.close();
		}
		if (records.length >= count) break;
	}
	return records.slice(-count);
}
