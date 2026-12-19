import { createServer, type Server } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const sockPath = vi.hoisted(() => ({ value: '' }));
vi.mock('#lib/server/config.js', () => ({
	config: {
		LOG_LEVEL: 'silent',
		get AGENT_SOCKET() {
			return sockPath.value;
		}
	}
}));

import { agent } from './client.js';

let server: Server;
afterAll(() => {
	server?.close();
});

// regression (user report): a call the panel gave up on went on running in the agent
describe('agent client', () => {
	it('asks the agent to cancel an op it stopped waiting for', async () => {
		sockPath.value = join(mkdtempSync(join(tmpdir(), 'atc-agent-')), 'a.sock');
		const frames: { id: string; op: string; params?: { id?: string } }[] = [];
		server = createServer((s) => {
			let buf = '';
			s.on('data', (d) => {
				buf += d.toString();
				for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
					frames.push(JSON.parse(buf.slice(0, i)) as (typeof frames)[number]);
					buf = buf.slice(i + 1);
				}
			});
		});
		await new Promise<void>((ok) => server.listen(sockPath.value, ok));
		await expect(agent.call('fs.du', { path: '/srv' }, { timeoutMs: 50 })).rejects.toMatchObject({
			code: 'timeout'
		});
		await vi.waitFor(() => expect(frames).toHaveLength(2));
		expect(frames[1]).toMatchObject({ op: 'agent.cancel', params: { id: frames[0].id } });
	});
});
