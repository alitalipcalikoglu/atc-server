import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	appAction,
	appLogs,
	appProcess,
	fakeSetProcess,
	installRuntime,
	listRuntimes
} from './app-runtime.js';
import { getJob, resetJobs } from './jobs.js';
import { parseLsRemote } from './deploy.js';

describe('app runtime fake seam', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		resetJobs();
	});

	it('tracks process state through actions', async () => {
		expect(await appProcess({ id: 'shop' })).toBeNull();
		fakeSetProcess('app-shop', 'online');
		expect((await appProcess({ id: 'shop' }))?.status).toBe('online');
		await appAction({ id: 'shop' }, 'stop');
		expect((await appProcess({ id: 'shop' }))?.status).toBe('stopped');
		expect((await appLogs({ id: 'shop' })).out[0]).toContain('app-shop');
		await appAction({ id: 'shop' }, 'delete');
		expect(await appProcess({ id: 'shop' })).toBeNull();
	});

	it('installs a runtime as a job', async () => {
		const job = installRuntime('v24.11.0');
		await new Promise((r) => setTimeout(r, 10));
		expect(getJob(job.id)?.status).toBe('ok');
		expect((await listRuntimes()).map((r) => r.version)).toContain('v24.11.0');
	});
});

describe('parseLsRemote', () => {
	it('returns the first commit hash', () => {
		expect(parseLsRemote('0123456789abcdef0123456789abcdef01234567\trefs/heads/main\n')).toBe(
			'0123456789abcdef0123456789abcdef01234567'
		);
		expect(parseLsRemote('')).toBeNull();
	});
});
