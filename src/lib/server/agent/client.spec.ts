import { createServer, type Server, type Socket } from 'node:net';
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

import { agent, resourceBusyText } from './client.js';
import { asPageRead } from '#lib/server/page-read.js';
import * as m from '#lib/paraglide/messages.js';

let server: Server;
let peer: Socket | undefined;
/** Every frame the fake agent received, over the one connection the client keeps. */
const frames: { id: string; op: string; params?: { id?: string } }[] = [];
afterAll(() => {
	server?.close();
});

// regression (user report): a call the panel gave up on went on running in the agent
describe('agent client', () => {
	it('asks the agent to cancel an op it stopped waiting for', async () => {
		sockPath.value = join(mkdtempSync(join(tmpdir(), 'atc-agent-')), 'a.sock');
		server = createServer((s) => {
			peer = s;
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

	// review (whole-project analysis): the agent ends the shared connection over a line past its limit,
	// and every other request on it with it
	it('does not send a request the agent would hang up on', async () => {
		frames.length = 0;
		await expect(
			agent.call('fs.write', { path: '/srv/x', content: 'ş'.repeat(600_000) } as never)
		).rejects.toMatchObject({ code: 'bad_request' });
		expect(frames).toEqual([]);
	});

	// the browser moved on to another page: the page read's agent work stops with it
	it('cancels the agent work of a page read the browser gave up', async () => {
		frames.length = 0;
		const browser = new AbortController();
		const read = asPageRead(browser.signal, () => agent.call('fs.du', { path: '/srv' }));
		await vi.waitFor(() => expect(frames.some((f) => f.op === 'fs.du')).toBe(true));
		browser.abort();
		await expect(read).rejects.toMatchObject({ code: 'cancelled' });
		const asked = frames.find((f) => f.op === 'fs.du');
		await vi.waitFor(() =>
			expect(frames).toContainEqual(
				expect.objectContaining({ op: 'agent.cancel', params: { id: asked?.id } })
			)
		);
	});

	// a second restart of a unit was refused by the agent with an English message on a Turkish page
	// regression (49ag): the agent's full heavy-op line reached the page as an English internal text
	it('turns the agent refusing for a full line into the translated try-again text', async () => {
		frames.length = 0;
		const call = agent.call('fs.du', { path: '/srv' });
		await vi.waitFor(() => expect(frames.some((f) => f.op === 'fs.du')).toBe(true));
		const id = frames.find((f) => f.op === 'fs.du')!.id;
		peer!.write(
			JSON.stringify({ id, ok: false, error: { code: 'busy', message: 'too many waiting' } }) + '\n'
		);
		await expect(call).rejects.toMatchObject({ code: 'busy', message: m.agent_error_busy() });
	});

	// review: heavy work waits for what the previous agent left running; "a few seconds" was not it
	it('says that work from before a restart is still running', async () => {
		frames.length = 0;
		const call = agent.call('fs.du', { path: '/srv' });
		await vi.waitFor(() => expect(frames.some((f) => f.op === 'fs.du')).toBe(true));
		const id = frames.find((f) => f.op === 'fs.du')!.id;
		const error = { code: 'busy', message: 'x', detail: { leftover: true } };
		peer!.write(JSON.stringify({ id, ok: false, error }) + '\n');
		await expect(call).rejects.toMatchObject({ message: m.agent_error_leftover() });
	});

	it('says which resource is busy in the page language', () => {
		expect(resourceBusyText({ resource: 'nginx' })).toContain('nginx');
		expect(resourceBusyText(undefined)).toBeNull();
	});
});
