import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(() => Promise.resolve()) }));
vi.mock('#lib/live.svelte.js', () => ({ live: { refreshed: vi.fn() } }));
vi.mock('#lib/loading.svelte.js', () => ({ track: (p: Promise<unknown>) => p }));

import { followJob, trayWindow } from './jobs-tray.svelte.js';

// an app delete or a VPN apply that outlived the request went on unseen: the page said "done"
describe('work handed over to a job', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		trayWindow.open = false;
		trayWindow.picked = null;
	});

	it('opens the job window on the job the action named', () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(new Response('{"jobs":[]}')))
		);
		expect(followJob({ ok: true, jobId: 'j1', inTray: true })).toBe(true);
		expect(trayWindow).toMatchObject({ open: true, picked: 'j1', first: 'j1' });
	});

	it('leaves pages that follow their own jobs alone', () => {
		expect(followJob({ ok: true, jobId: 'j2' })).toBe(false);
		expect(followJob({ ok: true })).toBe(false);
		expect(followJob(undefined)).toBe(false);
		expect(trayWindow.open).toBe(false);
	});
});
