import { describe, expect, it, vi } from 'vitest';

type Stat = { type: string; size: number; mtime: string; target: string | null };
const tree = new Map<string, Stat>();
vi.mock('#lib/server/config.js', () => ({ config: { AGENT_SOCKET: '/run/atc/agent.sock' } }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (_op: string, { path }: { path: string }) => {
			const st = tree.get(path);
			return st ? Promise.resolve(st) : Promise.reject(new Error('ENOENT'));
		}
	}
}));
const { configFiles } = await import('./files-view.js');

const file = (size: number): Stat => ({
	type: 'file',
	size,
	mtime: '2026-12-19T00:00:00Z',
	target: null
});
const link = (target: string): Stat => ({ type: 'symlink', size: 0, mtime: '', target });

describe('config files', () => {
	// regression (user report): a config file made persistent became a link and left the list
	it('lists a file kept under shared/ and edits it where it lives', async () => {
		const rel = '/srv/apps/shop/releases/r1';
		tree.clear();
		tree.set(`${rel}/package.json`, file(300));
		tree.set(`${rel}/ecosystem.config.cjs`, link('../../shared/ecosystem.config.cjs'));
		tree.set('/srv/apps/shop/shared/ecosystem.config.cjs', file(120));
		tree.set(`${rel}/.env`, link('/srv/apps/shop/shared/gone'));
		const list = await configFiles(rel);
		expect(list.map((f) => [f.name, f.path, f.shared])).toEqual([
			['package.json', `${rel}/package.json`, false],
			['ecosystem.config.cjs', '/srv/apps/shop/shared/ecosystem.config.cjs', true]
		]);
	});
});
