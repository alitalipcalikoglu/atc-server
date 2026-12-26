import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appProcess, fakeSetProcess, listRuntimes } from '#lib/server/apps/app-runtime.js';
import { loadDisks, loadInfo } from '#lib/server/host/monitor.js';
import { getService, listProcesses, listServices, listUpdates } from '#lib/server/host/system.js';
import { loadSystemSettings } from '#lib/server/host/system-settings.js';
import { listCrontab } from '#lib/server/host/crontab.js';

import { createDb, runMigrations } from '#lib/server/db/index.js';

const db = createDb(':memory:');
runMigrations(db);
vi.mock('#lib/server/db/index.js', async (original) => ({
	...(await original<Record<string, unknown>>()),
	getDb: () => db
}));

beforeEach(() => void vi.stubEnv('ATC_E2E_FAKE_STATS', '1'));
afterEach(() => void vi.unstubAllEnvs());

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
		() => {
			fakeSetProcess('app-shop', 'online');
			return appProcess({ id: 'shop' });
		}
	],
	['crontab', listCrontab]
])('what the browser tests see of %s is what the agent could say', async (_, read) => {
	expect(await read()).toBeTruthy();
});
