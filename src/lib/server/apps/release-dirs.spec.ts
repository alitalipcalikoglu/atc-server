import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted((): { standby: Record<string, { dir: string }> } => ({ standby: {} }));
vi.mock('#lib/server/apps/standby.js', () => ({ keptStandbys: () => state.standby }));

import { AgentError } from '#lib/shared/agent/protocol.js';
import { agent } from '#lib/server/agent/client.js';
import { linkedRelease, listReleaseDirs, removeReleaseDirs } from './release-dirs.js';

// regression: the release folders were deleted by the record alone; after a deploy that could
// not be finished the link may show another folder than the record, and that one is what runs
describe('linkedRelease', () => {
	const row = { dir: '/srv/apps/shop', currentRelease: '/srv/apps/shop/releases/20261201-000000' };
	const at = (real: string) => ({
		call: (() => Promise.resolve({ paths: [real] })) as never
	});
	it('names the release folder the link really points at', async () => {
		expect(await linkedRelease(row, at('/srv/apps/shop/releases/20261202-000000'))).toBe(
			'/srv/apps/shop/releases/20261202-000000'
		);
		// an app in a folder of its repository: the release is the folder under releases/
		expect(await linkedRelease(row, at('/srv/apps/shop/releases/20261202-000000/apps/web'))).toBe(
			'/srv/apps/shop/releases/20261202-000000'
		);
		// no link yet: it resolves to itself
		expect(await linkedRelease(row, at('/srv/apps/shop/current'))).toBeNull();
	});
	it('does not answer when the link cannot be read, so nothing is deleted', async () => {
		const down = { call: (() => Promise.reject(new Error('agent down'))) as never };
		await expect(linkedRelease(row, down)).rejects.toThrow('agent down');
	});
});

// regression: one of the three buttons did not ask the link, and the records of a folder that
// was kept went all the same: the next button took the folder for nobody's
it('keeps what runs, whichever button asks, and says which folders are gone', async () => {
	const dir = '/srv/apps/shop';
	const at = (n: string) => `${dir}/releases/${n}`;
	const deleted: string[] = [];
	const a = {
		call: ((op: string, p: { paths: string[]; below?: string }) => {
			if (op === 'fs.realpath') return Promise.resolve({ paths: [`${at('linked')}/apps/web`] });
			if (p.paths[0] === at('gone')) return Promise.reject(new AgentError('not_found', 'gone'));
			expect(p.below).toBe(dir);
			deleted.push(...p.paths);
			return Promise.resolve({ ok: true });
		}) as never
	};
	state.standby = { shop: { dir: at('beside') } };
	const row = { dir, currentRelease: at('live') };
	const all = ['live', 'linked', 'beside', 'gone', 'old'].map(at);
	expect(await removeReleaseDirs(row, all, a)).toEqual([at('gone'), at('old')]);
	expect(deleted).toEqual([at('old')]);
});

// regression: a link in place of `releases` listed the folders of another app as this one's
it('lists nothing when releases is a link to somewhere else', async () => {
	const call = vi
		.spyOn(agent, 'call')
		.mockImplementation((op: string) =>
			op === 'fs.realpath'
				? Promise.resolve({ paths: ['/srv/apps/shop', '/srv/apps/bank/releases'] })
				: Promise.reject(new Error('not asked for'))
		);
	expect(await listReleaseDirs('/srv/apps/shop')).toEqual([]);
	expect(call).toHaveBeenCalledTimes(1);
	call.mockRestore();
});
