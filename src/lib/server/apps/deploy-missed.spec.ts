import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as Db | null, started: [] as string[] }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
vi.mock('#lib/server/apps/deploy-jobs.js', () => ({
	deployJobKind: (kind: string, id: string) => `deploy:${kind}:${id}`,
	deployRunning: () => undefined,
	startDeploy: (_kind: string, id: string) => {
		state.started.push(id);
		return { id: 'job' };
	}
}));

import { appInput, createApp } from '#lib/server/apps/apps.js';
import { enableHook, getHookFor } from '#lib/server/apps/deploy-hooks.js';
import { findMissedPushes } from '#lib/server/apps/deploy-missed.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { deploy, jobQueue } from '#lib/server/db/schema.js';

const [A, B, C] = ['a', 'b', 'c'].map((x) => x.repeat(40));

// regression: a push that came while the panel was down or busy was never deployed
describe('findMissedPushes', () => {
	let db: Db;
	const look = (head: string | null) => {
		db.delete(jobQueue).run();
		return findMissedPushes(db, undefined, () => Promise.resolve(head));
	};
	beforeEach(() => {
		db = state.db = testDb();
		state.started = [];
		createApp(
			appInput.parse({
				name: 'Shop',
				source: { kind: 'git', url: 'https://github.com/acme/shop.git', branch: 'main' },
				script: 'index.js'
			}),
			db
		);
		enableHook('app', 'shop', db);
	});

	it('deploys a commit that came since the last look, once', async () => {
		// what was there when automatic deploys were turned on is not deployed unasked
		expect(await look(A)).toBe(0);
		expect(await look(A)).toBe(0);
		expect(await look(null)).toBe(0);
		expect(state.started).toEqual([]);
		expect(await look(B)).toBe(1);
		expect(state.started).toEqual(['shop']);
		expect(getHookFor('app', 'shop', db)).toMatchObject({ lastCommit: B, seenHead: B });
		expect(await look(B)).toBe(0);
	});

	it('leaves a commit that was deployed already, also one that was gone back from', async () => {
		await look(A);
		db.insert(deploy)
			.values({
				targetKind: 'app',
				targetId: 'shop',
				kind: 'git',
				status: 'failed',
				actor: 'a',
				startedAt: '2026-12-27T10:00:00Z',
				commit: C
			})
			.run();
		expect(await look(C)).toBe(0);
		expect(state.started).toEqual([]);
	});

	it('goes on when a server does not answer', async () => {
		expect(await findMissedPushes(db, undefined, () => Promise.reject(new Error('down')))).toBe(0);
	});
});
