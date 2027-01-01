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

import { agent } from './client.js';
import { agentErrorOf } from './error-text.js';

/** What is said of a refusal with this detail; `x`, the agent's own words, when nothing else is. */
const textOf = (detail: unknown): string =>
	agentErrorOf({ code: 'conflict', message: 'x', detail }).message;
import { asPageRead } from '#lib/server/platform/page-read.js';
import * as m from '#lib/paraglide/messages.js';

let server: Server;
let peer: Socket | undefined;
/** Every frame the fake agent received, over the one connection the client keeps. */
const frames: { id: string; op: string; params?: { id?: string } }[] = [];
afterAll(() => {
	server?.close();
});

// regression: a call the panel gave up on went on running in the agent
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

	// regression: where the caller named no limit a whole tree had the fifteen seconds of a single file
	it('gives work on a whole tree more time than work on one file', async () => {
		const timers = vi.spyOn(globalThis, 'setTimeout');
		const given = async (recursive: boolean) => {
			const ac = new AbortController();
			timers.mockClear();
			const before = frames.length;
			const call = agent.call(
				'fs.chown',
				{ path: '/srv/apps/shop', user: 'app-shop', recursive },
				{ signal: ac.signal }
			);
			await vi.waitFor(() => expect(frames.length).toBeGreaterThan(before));
			const limits = timers.mock.calls.map(([, ms]) => ms);
			ac.abort();
			await expect(call).rejects.toMatchObject({ code: 'cancelled' });
			// the question and the word that nobody waits for it any more
			await vi.waitFor(() => expect(frames).toHaveLength(before + 2));
			return limits;
		};
		expect(await given(true)).toContain(600_000);
		const one = await given(false);
		expect(one).toContain(15_000);
		expect(one).not.toContain(600_000);
		timers.mockRestore();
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

	// regression: an answer longer than a frame closed the one connection, and every backup
	// and deploy that ran on it ended as failed
	it('fails only the request whose answer is too long and keeps the others on the connection', async () => {
		frames.length = 0;
		const long = agent.call('fs.du', { path: '/srv/long' }, { timeoutMs: 5000 });
		const other = agent.call('fs.du', { path: '/srv/other' }, { timeoutMs: 5000 });
		const failed = expect(long).rejects.toMatchObject({
			code: 'internal',
			message: expect.stringContaining('longer than a frame') as string
		});
		await vi.waitFor(() => expect(frames).toHaveLength(2));
		const sock = peer!;
		const events: unknown[] = [];
		const third = agent.call(
			'fs.du',
			{ path: '/srv/third' },
			{ timeoutMs: 5000, onEvent: (_e, d) => events.push(d) }
		);
		await vi.waitFor(() => expect(frames).toHaveLength(3));
		// an event too long is left out, an answer too long fails its request; both in pieces
		const big = 'x'.repeat(1024 * 1024 + 100);
		sock.write(`{"id":"${frames[2].id}","event":"log","data":{"line":"${big.slice(0, 500_000)}`);
		sock.write(`${big.slice(500_000)}"}}\n`);
		sock.write(`{"id":"${frames[0].id}","ok":true,"result":{"bytes":1,"text":"${big}"}}\n`);
		await failed;
		sock.write(`{"id":"${frames[2].id}","event":"log","data":{"line":"short"}}\n`);
		sock.write(`{"id":"${frames[1].id}","ok":true,"result":{"bytes":7,"files":0}}\n`);
		sock.write(`{"id":"${frames[2].id}","ok":true,"result":{"bytes":9,"files":0}}\n`);
		await expect(other).resolves.toMatchObject({ bytes: 7 });
		await expect(third).resolves.toMatchObject({ bytes: 9 });
		expect(events).toEqual([{ line: 'short' }]);
		// the connection is the one it was
		expect(peer).toBe(sock);
		expect(sock.destroyed).toBe(false);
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
	// regression: the agent's full heavy-op line reached the page as an English internal text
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

	// regression: heavy work waits for what the previous agent left running; "a few seconds" was not it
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
		expect(textOf({ resource: 'nginx' })).toContain('nginx');
		expect(textOf(undefined)).toBe('x');
	});

	// regression: a Node release whose list of sums nobody of Node's team signed is refused by
	// the agent; the job has to say why in the page language, and what to do about it
	it('says why a Node release was not taken', async () => {
		const said = (detail: unknown) => textOf(detail);
		const refusal = { reason: 'signature', version: 'v26.1.0' };
		expect(said({ ...refusal, why: 'unknown_key', key: 'ABCD1234' })).toMatch(
			/v26\.1\.0.*ABCD1234.*paneli güncelleyip/
		);
		expect(said({ ...refusal, why: 'bad' })).toContain('imzası geçerli değil');
		expect(said({ ...refusal, why: 'missing' })).toContain('imzalanmamış');
		expect(said({ ...refusal, why: 'no_verifier' })).toContain('gpgv paketini');
		// a refusal of a kind this panel does not know yet is still a refusal
		expect(said({ ...refusal, why: 'something new' })).toContain('imzası geçerli değil');
		expect(textOf({ reason: 'ssh_lockout' })).toBe('x');
		expect(textOf(null)).toBe('x');
		// regression: a read on a disk that does not answer names the path, not "no answer"
		expect(textOf({ deadDisk: '/mnt/nfs/a' })).toContain('/mnt/nfs/a');
		expect(textOf(null)).toBe('x');
		// and it is what the caller gets, in place of the agent's own line
		frames.length = 0;
		const call = agent.call('runtime.install', { version: 'v26.1.0' });
		await vi.waitFor(() => expect(frames.some((f) => f.op === 'runtime.install')).toBe(true));
		const id = frames.find((f) => f.op === 'runtime.install')!.id;
		const error = { code: 'exec_failed', message: 'x', detail: { ...refusal, why: 'missing' } };
		peer!.write(JSON.stringify({ id, ok: false, error }) + '\n');
		await expect(call).rejects.toMatchObject({
			code: 'exec_failed',
			message: m.agent_error_node_unsigned({ version: 'v26.1.0' }),
			detail: error.detail
		});
	});
});
