import { holdWorkers } from './worker.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:net';
import { handleLine, startServer } from './server.ts';
import { responseFrame, type ResponseFrame } from '../../src/lib/shared/agent/protocol.ts';

const parse = (line: string | undefined): ResponseFrame =>
	responseFrame.parse(JSON.parse(line ?? ''));
import './ops/system.ts';
import './ops/fs.ts';
import './ops/fs-upload.ts';
import { readFile, rm } from 'node:fs/promises';
import { MAX_FRAME_BYTES, UPLOAD_CHUNK_BYTES } from '../../src/lib/shared/agent/protocol.ts';

const sock = join(tmpdir(), `atc-agent-test-${process.pid}.sock`);
let server: Server;

function roundtrip(lines: string[]): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const c = createConnection(sock);
		let buf = '';
		c.setEncoding('utf8');
		c.on('data', (d: string) => {
			buf += d;
			if (buf.split('\n').filter(Boolean).length >= lines.length) {
				c.end();
				resolve(buf.split('\n').filter(Boolean));
			}
		});
		c.on('error', reject);
		c.on('connect', () => c.write(lines.join('\n') + '\n'));
	});
}

beforeAll(async () => {
	server = await startServer({ socketPath: sock });
});

// audit 2026-12-23: events were written whatever the panel read, and a wait for room on a
// connection that had gone never ended
describe('a panel that reads slower than the agent writes', () => {
	it('ends who follows a log, and never leaves out an event of another operation', async () => {
		const { EVENT_BACKLOG_MAX, eventFate } = await import('./server.ts');
		expect(eventFate(0, true)).toBe('send');
		expect(eventFate(EVENT_BACKLOG_MAX, true)).toBe('send');
		expect(eventFate(EVENT_BACKLOG_MAX + 1, true)).toBe('end');
		// regression (1.62.17, before its release): lines of a list were left out as if they were
		// a log, and the list of the snapshots of big repositories came back short
		expect(eventFate(EVENT_BACKLOG_MAX * 100, false)).toBe('send');
	});

	it('stops waiting for room when the connection closes or the work is stopped', async () => {
		const { whenRoom } = await import('./server.ts');
		const { Socket } = await import('node:net');
		const calls: string[] = [];
		const closing = new Socket();
		whenRoom(closing, new AbortController().signal, () => calls.push('closed'));
		closing.emit('close');
		closing.emit('drain');
		const stopped = new Socket();
		const ac = new AbortController();
		whenRoom(stopped, ac.signal, () => calls.push('stopped'));
		ac.abort();
		stopped.emit('drain');
		const drained = new Socket();
		whenRoom(drained, new AbortController().signal, () => calls.push('room'));
		drained.emit('drain');
		drained.emit('close');
		expect(calls).toEqual(['closed', 'stopped', 'room']);
		expect(closing.listenerCount('drain') + stopped.listenerCount('close')).toBe(0);
	});
});

// audit 2026-12-23: at the agent's stop nothing ended what followed a log, and the programs behind
// them (`journalctl -f`, `tail -F`) stayed on the server after every restart
describe('the stop of the agent', () => {
	it('ends what follows a log, and names nothing else a follower', async () => {
		const { defineOp } = await import('./ops/registry.ts');
		const { Socket } = await import('node:net');
		const { endFollowers, isFollower } = await import('./server.ts');
		expect(['events.follow', 'journal.follow', 'docker.logs.follow'].every(isFollower)).toBe(true);
		expect(['restic.backup', 'fs.read', 'followers.list'].some(isFollower)).toBe(false);
		const untilAbort = ((_p: unknown, ctx: { signal: AbortSignal }) =>
			new Promise((resolve) =>
				ctx.signal.addEventListener('abort', () => resolve({ ended: true }))
			)) as never;
		defineOp('events.follow' as never, untilAbort);
		const sock = new Socket();
		sock.write = () => true;
		Object.defineProperty(sock, 'writable', { value: true });
		const inflight = new Map<string, AbortController>();
		const follow = handleLine(
			sock,
			JSON.stringify({ id: 'f1', op: 'events.follow', params: {} }),
			inflight
		);
		await new Promise((r) => setTimeout(r, 10));
		expect(endFollowers()).toBe(1);
		await follow;
		expect(inflight.has('f1')).toBe(false);
		expect(endFollowers()).toBe(0);
	});
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** One request after the other on one connection; rejects when the agent closes it. */
function talk(): {
	call: (op: string, params: unknown) => Promise<ResponseFrame>;
	end: () => void;
} {
	const c = createConnection(sock);
	c.setEncoding('utf8');
	let buf = '';
	let n = 0;
	const waiting = new Map<string, { ok: (f: ResponseFrame) => void; no: (e: Error) => void }>();
	c.on('data', (d: string) => {
		buf += d;
		for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
			const frame = JSON.parse(buf.slice(0, nl)) as { id: string; ok?: boolean };
			buf = buf.slice(nl + 1);
			if ('ok' in frame) waiting.get(frame.id)?.ok(parse(JSON.stringify(frame)));
		}
	});
	const closed = () => waiting.forEach((w) => w.no(new Error('connection closed by the agent')));
	c.on('close', closed);
	c.on('error', closed);
	return {
		call: (op, params) =>
			new Promise((ok, no) => {
				const id = `t${++n}`;
				waiting.set(id, { ok, no });
				c.write(JSON.stringify({ id, op, params }) + '\n');
			}),
		end: () => c.end()
	};
}

describe('agent server', () => {
	// review (whole-project analysis): a full upload chunk was a frame over the limit, the agent
	// closed the connection on it and everything else running on that connection was cancelled
	it('takes a file in full-size chunks over the real socket', async () => {
		const path = join(tmpdir(), `atc-agent-upload-${process.pid}.bin`);
		const size = UPLOAD_CHUNK_BYTES * 2 + 123;
		const t = talk();
		try {
			const begin = await t.call('fs.uploadBegin', { path, size, overwrite: true });
			if (!begin.ok) throw new Error(begin.error.message);
			const { uploadId } = begin.result as { uploadId: string };
			for (let sent = 0; sent < size; sent += UPLOAD_CHUNK_BYTES) {
				const data = Buffer.alloc(Math.min(UPLOAD_CHUNK_BYTES, size - sent), 97).toString('base64');
				expect((await t.call('fs.uploadChunk', { uploadId, data })).ok).toBe(true);
			}
			expect((await t.call('fs.uploadEnd', { uploadId, abort: false })).ok).toBe(true);
			expect((await readFile(path)).length).toBe(size);
		} finally {
			t.end();
			await rm(path, { force: true });
		}
	});

	it('changes no files while workers of the previous agent run, and still answers', async () => {
		const t = talk();
		holdWorkers(true);
		try {
			const path = join(tmpdir(), 'atc-agent-held');
			const refused = await t.call('fs.mkdir', { path });
			expect(refused).toMatchObject({ error: { code: 'busy', detail: { leftover: true } } });
			expect(await t.call('agent.ping', {})).toMatchObject({ result: { workers: 'waiting' } });
			expect((await t.call('fs.stat', { path: tmpdir() })).ok).toBe(true);
		} finally {
			holdWorkers(false);
			t.end();
		}
	});

	it('answers ping and system.info', async () => {
		const [a, b] = await roundtrip([
			JSON.stringify({ id: '1', op: 'agent.ping', params: {} }),
			JSON.stringify({ id: '2', op: 'system.info' })
		]);
		const frames = [parse(a), parse(b)].sort((x, y) => x.id.localeCompare(y.id));
		expect(frames[0]).toMatchObject({ id: '1', ok: true, result: { protocol: 1 } });
		expect(frames[1]).toMatchObject({ id: '2', ok: true, result: { arch: process.arch } });
		const info = frames[1]!;
		if (!info.ok) throw new Error('expected ok');
		expect((info.result as { memory: { totalBytes: number } }).memory.totalBytes).toBeGreaterThan(
			0
		);
	});
	it('rejects unknown ops, bad params and invalid JSON', async () => {
		const out = await roundtrip([
			JSON.stringify({ id: 'x', op: 'nope' }),
			JSON.stringify({ id: 'y', op: 'agent.ping', params: { extra: 1 } }),
			'{not json'
		]);
		const codes = out
			.map((l) => parse(l))
			.map((f) => (f.ok ? 'ok' : f.error.code))
			.sort();
		expect(codes).toEqual(['bad_request', 'bad_request', 'unknown_op']);
	});
});

describe('frames at the limit', () => {
	// audit 2026-12-23: a request near the limit that arrived together with the next one was taken
	// for one frame too long; the agent closed the connection, and with it all the panel had running
	it('answers a request near the limit and the one right behind it', async () => {
		const pad = (chars: number) =>
			JSON.stringify({ id: `p${chars}`, op: 'agent.ping', params: { pad: 'x'.repeat(chars) } });
		const big = pad(MAX_FRAME_BYTES - 200);
		expect(big.length).toBeLessThan(MAX_FRAME_BYTES);
		const answers = await roundtrip([big, pad(20_000)]);
		expect(answers.map((a) => parse(a))).toEqual([
			expect.objectContaining({
				ok: false,
				error: expect.objectContaining({ code: 'bad_request' }) as unknown
			}),
			expect.objectContaining({
				ok: false,
				error: expect.objectContaining({ code: 'bad_request' }) as unknown
			})
		]);
	});

	it('sends no event the panel would close the connection over, and still answers', async () => {
		const { defineOp } = await import('./ops/registry.ts');
		const { Socket } = await import('node:net');
		defineOp(
			'pm2.follow' as never,
			((_p: unknown, ctx: { emit: (event: 'log', data: unknown) => void }) => {
				ctx.emit('log', { stream: 'out', line: 'before', at: '' });
				// a megabyte of bytes that each take six characters on the way
				ctx.emit('log', { stream: 'out', line: '\u0000'.repeat(MAX_FRAME_BYTES), at: '' });
				ctx.emit('log', { stream: 'out', line: 'after', at: '' });
				return Promise.resolve({ ended: true });
			}) as never
		);
		const sock = new Socket();
		const written: string[] = [];
		sock.write = (chunk: string) => {
			written.push(String(chunk));
			return true;
		};
		Object.defineProperty(sock, 'writable', { value: true });
		await handleLine(
			sock,
			JSON.stringify({
				id: 'l1',
				op: 'pm2.follow',
				params: { name: 'shop' }
			}),
			new Map()
		);
		expect(written.every((w) => w.length <= MAX_FRAME_BYTES)).toBe(true);
		const frames = written.map((w) => JSON.parse(w) as { data?: { line: string }; ok?: boolean });
		expect(frames.map((f) => f.data?.line ?? f.ok)).toEqual(['before', 'after', true]);
	});
});

describe('agent.cancel', () => {
	it('aborts an in-flight op through its signal', async () => {
		const { defineOp } = await import('./ops/registry.ts');
		const { Socket } = await import('node:net');
		defineOp(
			'journal.follow' as never,
			((_p: unknown, ctx: { signal: AbortSignal }) =>
				new Promise((resolve) =>
					ctx.signal.addEventListener('abort', () => resolve({ ended: true }))
				)) as never
		);
		const sock = new Socket();
		const written: string[] = [];
		sock.write = (chunk: string) => {
			written.push(String(chunk));
			return true;
		};
		Object.defineProperty(sock, 'writable', { value: true });
		const inflight = new Map<string, AbortController>();
		const run = handleLine(
			sock,
			JSON.stringify({ id: 'f1', op: 'journal.follow', params: {} }),
			inflight
		);
		await new Promise((r) => setTimeout(r, 10));
		expect(inflight.has('f1')).toBe(true);
		await handleLine(
			sock,
			JSON.stringify({ id: 'c1', op: 'agent.cancel', params: { id: 'f1' } }),
			inflight
		);
		await run;
		expect(written.map((w) => JSON.parse(w) as { id: string; ok?: boolean })).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'c1', ok: true, result: { cancelled: true } }),
				expect.objectContaining({ id: 'f1', ok: true })
			])
		);
		expect(inflight.size).toBe(0);
	});
});
