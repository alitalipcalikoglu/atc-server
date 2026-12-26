import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ noted: [] as string[][] }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, target?: string) =>
		state.noted.push([action, target ?? ''])
}));
vi.mock('#lib/server/agent/client.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/agent/client.js')>()),
	agent: {
		call: (op: string) =>
			op === 'fs.stat'
				? Promise.resolve({ type: 'file', size: 3 })
				: op === 'fs.read'
					? Promise.resolve({ size: 3, mtime: '', version: 'v', binary: false, content: 'abc' })
					: Promise.reject(new Error(op))
	}
}));
vi.mock('#lib/server/host/files.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/host/files.js')>()),
	downloadStream: () => new ReadableStream({ start: (c) => c.close() })
}));

const download = await import('./+server.js');
const read = await import('../read/+server.js');

const event = (address: string) =>
	({
		url: new URL(`https://panel.test${address}`),
		locals: { user: { username: 'admin' }, session: { sudoUntil: null } },
		getClientAddress: () => '203.0.113.9'
	}) as unknown as Parameters<typeof download.GET>[0];

beforeEach(() => {
	state.noted = [];
});

// audit 2026-12-23: `&inline=1` on any file skipped the line in the audit log, and the file still
// came as a download
describe('a file that leaves the server', () => {
	it('is noted, whatever the address asks for', async () => {
		for (const address of [
			'/api/files/download?path=/etc/shadow',
			'/api/files/download?path=/etc/shadow&inline=1',
			'/api/files/download?path=/srv/page.svg&inline=1'
		]) {
			const answer = await download.GET(event(address));
			expect(answer.headers.get('content-disposition'), address).toMatch(/^attachment/);
		}
		expect(state.noted).toEqual([
			['files.download', '/etc/shadow'],
			['files.download', '/etc/shadow'],
			['files.download', '/srv/page.svg']
		]);
	});

	it('is not noted when it is a picture the page draws', async () => {
		const answer = await download.GET(event('/api/files/download?path=/srv/logo.png&inline=1'));
		expect(answer.headers.get('content-disposition')).toMatch(/^inline/);
		expect(state.noted).toEqual([]);
		// the same picture as a download is
		await download.GET(event('/api/files/download?path=/srv/logo.png'));
		expect(state.noted).toEqual([['files.download', '/srv/logo.png']]);
	});

	it('is noted when the editor opens its text', async () => {
		const answer = await read.GET(event('/api/files/read?path=/etc/hosts') as never);
		expect(await answer.json()).toMatchObject({ state: 'text', content: 'abc' });
		expect(state.noted).toEqual([['files.read', '/etc/hosts']]);
		// nothing was read: nothing to note
		await read.GET(event('/api/files/read?path=relative') as never);
		expect(state.noted).toHaveLength(1);
	});
});
