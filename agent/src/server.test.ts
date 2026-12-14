import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:net';
import { startServer } from './server.ts';
import { responseFrame, type ResponseFrame } from '../../src/lib/shared/agent/protocol.ts';

const parse = (line: string | undefined): ResponseFrame =>
	responseFrame.parse(JSON.parse(line ?? ''));
import './ops/system.ts';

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
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('agent server', () => {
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
