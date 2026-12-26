import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appProcess, listRuntimes } from '#lib/server/apps/app-runtime.js';
import { loadDisks, loadInfo } from '#lib/server/host/monitor.js';
import { getService, listProcesses, listServices, listUpdates } from '#lib/server/host/system.js';
import { loadSystemSettings } from '#lib/server/host/system-settings.js';
import { listCrontab } from '#lib/server/host/crontab.js';

import { startFakeApp } from '#lib/server/agent/stand-ins-testing.js';
import { testDb } from '#lib/server/db/db-testing.js';

const db = testDb();
vi.mock('#lib/server/agent/client.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	agent: (await import('#lib/server/agent/stand-ins-testing.js')).standInAgent
}));
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	getDb: () => db
}));

beforeEach(() => void vi.stubEnv('ATC_E2E_FAKE_STATS', '1'));
afterEach(() => void vi.unstubAllEnvs());

// each answer goes through the agent's own schema on its way (checked.ts): a wrong one is an error here.
// phase 127: the sizes of a made-up disk were no whole numbers, which only a page in a browser told
it.each([
	['disks', loadDisks],
	['info', loadInfo],
	['settings', loadSystemSettings],
	['services', listServices],
	['service', () => getService('caddy.service')],
	['updates', () => listUpdates(false)],
	['processes', () => listProcesses('cpu', 'desc', 10)],
	['runtimes', listRuntimes],
	[
		'an app',
		async () => {
			await startFakeApp('app-shop');
			return appProcess({ id: 'shop' });
		}
	],
	['crontab', listCrontab]
])('what the browser tests see of %s passes the schema of the agent', async (_, read) => {
	await expect(read()).resolves.toBeDefined();
});
