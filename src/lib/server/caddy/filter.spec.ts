// The panel's own build of Caddy: looked at before every load, missed aloud, renewed at night.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CADDY_FILTER } from '#lib/shared/caddy-filter.js';
import type { AgentLike } from '#lib/server/agent/client.js';

const { sites, fire, resolve } = vi.hoisted(() => ({
	sites: { rows: [] as { name: string; rules: string | null }[] },
	fire: vi.fn(),
	resolve: vi.fn()
}));
vi.mock('#lib/server/db/index.js', () => ({ getDb: () => ({}) }));
vi.mock('#lib/server/sites/site-rows.js', () => ({ listSites: () => sites.rows }));
vi.mock('#lib/server/notify/events.js', () => ({ fire, resolve }));

const {
	filterForLoad,
	filterMasks,
	filterMissing,
	filterReady,
	removeFilter,
	renewFilter,
	repairFilter
} = await import('./filter.js');
const { resetJobs, untilDone } = await import('#lib/server/platform/jobs.js');

const guarded = {
	name: 'Shop',
	rules: JSON.stringify({ waf: { mode: 'block', skip: [], open: [] } })
};
function server(active: string | null | Error, broken: string | null = null) {
	const calls: string[] = [];
	const call = (op: string) => {
		calls.push(op);
		if (op === 'caddy.filter.install') [active, broken] = [CADDY_FILTER.version, null];
		if (op === 'caddy.filter.remove') active = null;
		return active instanceof Error ? Promise.reject(active) : Promise.resolve({ active, broken });
	};
	return { calls, a: { call } as unknown as AgentLike };
}
const apply = vi.fn(() => Promise.resolve());

beforeEach(() => {
	resetJobs();
	sites.rows = [];
	vi.clearAllMocks();
});

describe("the panel's own build of Caddy", () => {
	it('is told about when a site needs it and it is not there', async () => {
		sites.rows = [guarded, { name: 'Plain', rules: null }];
		await filterForLoad({} as never, server(null).a);
		expect([filterReady(), filterMissing()]).toEqual([false, true]);
		expect(fire).toHaveBeenCalledOnce();
		await filterForLoad({} as never, server('2.11.9-1').a);
		expect(filterReady()).toBe(true);
		expect(resolve).toHaveBeenCalledOnce();
		// the first build refuses a config that names the encoder it does not have
		expect(filterMasks()).toBe(false);
		await filterForLoad({} as never, server(CADDY_FILTER.version).a);
		expect(filterMasks()).toBe(true);
	});

	it('is never taken for missing because the agent gave no answer', async () => {
		const away = server(new Error('agent away'));
		await expect(filterForLoad({} as never, away.a)).resolves.toBeUndefined();
		sites.rows = [guarded];
		await expect(filterForLoad({} as never, away.a)).rejects.toThrow('agent away');
		expect(fire).not.toHaveBeenCalled();
	});

	it('is renewed at night, installed where a site misses it, and left alone otherwise', async () => {
		const run = async (active: string | null) => {
			const s = server(active);
			await renewFilter(apply, {} as never, s.a);
			return s.calls.includes('caddy.filter.install');
		};
		expect(await run(null)).toBe(false);
		expect(await run(CADDY_FILTER.version)).toBe(false);
		expect(await run('2.0.0-1')).toBe(true);
		sites.rows = [guarded];
		expect(await run(null)).toBe(true);
		expect(apply).toHaveBeenCalledTimes(2);
	});

	// regression: a build that was deleted under a running Caddy was missed only at the next restart
	it('is put back at once when it is missing or broken, and not with every save', async () => {
		sites.rows = [guarded];
		const s = server(CADDY_FILTER.version, 'the file is gone');
		await filterForLoad({} as never, s.a);
		expect(filterReady()).toBe(true);
		expect(fire).toHaveBeenCalledOnce();
		await untilDone(() => repairFilter(apply, {} as never, s.a, 1)!);
		expect(s.calls).toContain('caddy.filter.install');
		await filterForLoad({} as never, server(null).a);
		expect(repairFilter(apply, {} as never, s.a, 2)).toBeNull();
		await untilDone(() => repairFilter(apply, {} as never, s.a, 2 + 60 * 60_000)!);
		sites.rows = [];
		expect(repairFilter(apply, {} as never, s.a, Infinity)).toBeNull();
	});

	it('is renewed at night when it is broken, also where no site needs it', async () => {
		const s = server(null, 'the file is gone');
		await renewFilter(apply, {} as never, s.a);
		expect(s.calls).toContain('caddy.filter.install');
	});

	it('goes only after a config without it was loaded', async () => {
		const s = server('2.11.9-1');
		await untilDone(() => removeFilter(() => Promise.resolve(s.calls.push('load')), s.a));
		expect(s.calls).toEqual(['load', 'caddy.filter.remove', 'caddy.filter.status']);
		expect(filterReady()).toBe(false);
	});
});
