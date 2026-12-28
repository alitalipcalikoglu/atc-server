import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createDb } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({
	db: null as ReturnType<typeof createDb> | null,
	audits: [] as { action: string; detail?: unknown }[]
}));
vi.mock('#lib/server/auth/guard.js', () => ({ requireSudo: () => undefined }));
vi.mock('#lib/server/platform/audit.js', () => ({
	audit: (_actor: string, action: string, _target?: string, detail?: unknown) =>
		state.audits.push({ action, detail })
}));
vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('#lib/server/config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 7).toString('base64'),
		DATA_DIR: '/var/lib/atc-test'
	}
}));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import {
	checkAction,
	clearAction,
	clearTokenAction,
	saveSourceAction,
	sourceFlagAction,
	startAction,
	switchAction
} from './update-actions.js';
import { fakeUpdates } from './updates-fake.js';
import { getSource, lastUpdate, resetUpdateCache, setSource } from './updates.js';
import { loadUpdates, updateAttention } from './update-view.js';
import { cancelJob, resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import { openToNewWork } from '#lib/server/platform/new-work.js';
import { testDb } from '#lib/server/db/db-testing.js';

function event(fields: Record<string, string> = {}) {
	return {
		locals: { user: { username: 'admin' } },
		url: new URL('http://x/settings?tab=updates'),
		request: new Request('http://x/settings?tab=updates', {
			method: 'POST',
			body: new URLSearchParams(fields)
		}),
		getClientAddress: () => '127.0.0.1'
	} as unknown as RequestEvent;
}
const lastAudit = () => state.audits[state.audits.length - 1];

describe('update actions', () => {
	beforeEach(() => {
		process.env.ATC_E2E_FAKE_STATS = '1';
		const db = testDb();
		state.db = db;
		state.audits.length = 0;
		resetUpdateCache();
	});
	afterEach(() => {
		delete process.env.ATC_E2E_FAKE_STATS;
		openToNewWork();
	});

	it('checks and reports the release; a private repository is an error with a readable text', async () => {
		expect(updateAttention()).toBeNull();
		const ok = await checkAction(event());
		expect(ok).toMatchObject({ ok: true, available: true, version: '9.9.9' });
		expect(lastAudit()?.action).toBe('update.check');
		expect(updateAttention()).toEqual({ version: '9.9.9' });

		setSource({ repo: 'e2e/private', includePrerelease: false, autoCheck: true });
		const bad = await checkAction(event());
		expect(bad).toMatchObject({ ok: false });
		expect(bad.ok === false && bad.error).toContain('özel');
		expect(lastAudit()?.action).toBe('update.check.failed');
		expect(updateAttention()).toBeNull();
	});

	it('starts only the release the confirm showed', async () => {
		await checkAction(event());
		const stale = await startAction(event({ tag: 'v1.0.1' }));
		expect(stale).toMatchObject({ ok: false });
		expect(lastUpdate(state.db!)).toBeNull();

		const out = await startAction(event({ tag: 'v9.9.9' }));
		expect(out).toMatchObject({ ok: true, version: '9.9.9' });
		expect(lastUpdate(state.db!)).toMatchObject({ version: '9.9.9' });
		expect(lastAudit()).toMatchObject({ action: 'update.start', detail: { tag: 'v9.9.9' } });
		expect((await loadUpdates()).last).toMatchObject({ version: '9.9.9', status: 'running' });

		expect(await startAction(event({ tag: 'v9.9.9', extra: 'x' }))).toMatchObject({ ok: false });
	});

	it('switches only to an installed release that is not the active one', async () => {
		const { current, releases } = fakeUpdates();
		expect(await switchAction(event({ path: current }))).toMatchObject({ ok: false });
		expect(await switchAction(event({ path: '/etc' }))).toMatchObject({ ok: false });
		const other = {
			path: '/opt/atc-server/releases/0.0.9-20260101000000',
			version: '0.0.9',
			installedAt: '2026-01-01T00:00:00Z'
		};
		releases.push(other);
		expect(await switchAction(event({ path: other.path }))).toMatchObject({
			ok: true,
			version: '0.0.9'
		});
		releases.pop();
	});

	// regression: an update restarted the panel in the middle of a backup
	it('waits for running work unless told not to', async () => {
		await checkAction(event());
		let end = (): void => undefined;
		startJob('backup.run', () => new Promise<void>((done) => (end = done)));
		const waiting = await startAction(event({ tag: 'v9.9.9', wait: '1' }));
		expect(waiting).toHaveProperty('jobId');
		expect(waiting).not.toHaveProperty('updateId');
		expect(lastUpdate(state.db!)).toBeNull();
		cancelJob((waiting as unknown as { jobId: string }).jobId);
		const now = await startAction(event({ tag: 'v9.9.9', wait: '0' }));
		expect(now).toHaveProperty('updateId');
		end();
		resetJobs();
	});

	it('clears the recorded run', async () => {
		await checkAction(event());
		await startAction(event({ tag: 'v9.9.9' }));
		expect(await clearAction(event())).toMatchObject({ ok: true });
		expect(lastUpdate(state.db!)).toBeNull();
		expect(lastAudit()?.action).toBe('update.clear');
	});

	it('validates the repository, keeps the token when blank and never audits it', async () => {
		const bad = await saveSourceAction(event({ repo: 'not a repo', token: '' }));
		expect(bad).toMatchObject({ ok: false });
		expect(bad.ok === false && bad.fieldErrors?.repo).toBeTruthy();
		expect(getSource(state.db!).repo).not.toBe('not a repo');

		await saveSourceAction(event({ repo: 'me/panel', token: 'ghp_topsecret' }));
		const first = getSource(state.db!);
		expect(first.repo).toBe('me/panel');
		expect(first.tokenEnc).toBeTruthy();
		await saveSourceAction(event({ repo: 'me/panel', token: '' }));
		expect(getSource(state.db!).tokenEnc).toBe(first.tokenEnc);
		expect(JSON.stringify(state.audits)).not.toContain('ghp_topsecret');
		expect(state.audits[0]?.detail).toEqual({ repo: 'me/panel', tokenChanged: true });
		expect((await loadUpdates()).source).toMatchObject({ repo: 'me/panel', hasToken: true });
	});

	it('removes the stored token on request and keeps the rest of the source', async () => {
		await saveSourceAction(event({ repo: 'me/panel', token: 'ghp_topsecret' }));
		await sourceFlagAction(event({ flag: 'includePrerelease', value: 'true' }));
		expect(await clearTokenAction(event())).toMatchObject({ ok: true });
		expect(getSource(state.db!)).toMatchObject({
			repo: 'me/panel',
			tokenEnc: null,
			includePrerelease: true
		});
		expect((await loadUpdates()).source).toMatchObject({ hasToken: false });
		expect(state.audits.map((a) => a.action)).toContain('update.token.clear');
		expect(JSON.stringify(state.audits)).not.toContain('ghp_topsecret');
	});

	it('toggles the single flags and rejects unknown ones', async () => {
		expect(
			await sourceFlagAction(event({ flag: 'includePrerelease', value: 'true' }))
		).toMatchObject({ ok: true });
		expect(getSource(state.db!)).toMatchObject({ includePrerelease: true, autoCheck: true });
		await sourceFlagAction(event({ flag: 'autoCheck', value: 'false' }));
		expect(getSource(state.db!)).toMatchObject({ includePrerelease: true, autoCheck: false });
		expect(await sourceFlagAction(event({ flag: 'repo', value: 'true' }))).toMatchObject({
			ok: false
		});
	});
});
