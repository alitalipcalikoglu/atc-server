// audit 2026-12-23: when pm2 did not answer the API reported every app as having no process, with
// nothing in the answer that told the two apart
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pm2 = vi.hoisted(() => ({ processes: vi.fn() }));
vi.mock('#lib/server/apps/app-runtime.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/apps/app-runtime.js')>()),
	appProcesses: pm2.processes
}));
vi.mock('#lib/server/apps/apps.js', async (actual) => ({
	...(await actual<typeof import('#lib/server/apps/apps.js')>()),
	appsPage: () => ({
		rows: [{ id: 'shop', name: 'Shop', port: 4000, currentRelease: '/srv/apps/shop/releases/r1' }],
		total: 1
	}),
	getApp: vi.fn()
}));

const { ENDPOINTS } = await import('./endpoints.js');
const list = ENDPOINTS.find((e) => e.method === 'GET' && e.path === '/apps')!;
const rows = async () => {
	const out = (await list.handle({ query: { limit: 10, offset: 0 } } as never)) as {
		items: { processKnown: boolean; process: unknown }[];
	};
	return list.response.parse(out.items) as { processKnown: boolean; process: unknown }[];
};

// in braces: a function that a hook returns is called after the test, and this one is the mock
beforeEach(() => {
	pm2.processes.mockReset();
});

describe('GET /apps', () => {
	it('says that the process is known when pm2 answered, also for an app without one', async () => {
		pm2.processes.mockResolvedValue(new Map([['shop', null]]));
		expect(await rows()).toMatchObject([{ processKnown: true, process: null }]);
	});

	it('says that it is not known when pm2 did not answer', async () => {
		pm2.processes.mockRejectedValue(new Error('pm2 timeout'));
		expect(await rows()).toMatchObject([{ processKnown: false, process: null }]);
	});
});
