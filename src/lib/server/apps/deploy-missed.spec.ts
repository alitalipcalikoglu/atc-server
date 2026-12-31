import { sql } from 'drizzle-orm';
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

import { createApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { disableHook, enableHook, getHookFor } from '#lib/server/apps/deploy-hooks.js';
import { findMissedPushes } from '#lib/server/apps/deploy-missed.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { deploy, deployHook, jobQueue } from '#lib/server/db/schema.js';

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
		enableHook('app', 'shop', db, A);
	});
	const again = (head: string | null) => {
		disableHook('app', 'shop', db);
		enableHook('app', 'shop', db, head);
	};
	const deployed = (commit: string, status: 'ok' | 'failed') =>
		db
			.insert(deploy)
			.values({
				targetKind: 'app',
				targetId: 'shop',
				kind: 'git',
				status,
				actor: 'a',
				startedAt: '2026-12-27T10:00:00Z',
				commit
			})
			.run();

	// regression: the first look took what it found as its beginning, a lost push included
	it('deploys at its first look what came since automatic deploys were turned on', async () => {
		expect(await look(B)).toBe(1);
		// the Git server gave no answer then: compared with what runs
		deployed(B, 'ok');
		again(null);
		expect(await look(B)).toBe(0);
		expect(await look(C)).toBe(1);
	});

	it('loses nothing when neither the branch nor a deploy was there to begin with', async () => {
		again(null);
		expect(await look(null)).toBe(0);
		expect(await look(B)).toBe(1);
	});

	it('leaves what is there at the first look of a hook from before the beginning was kept', async () => {
		db.update(deployHook).set({ seenHead: null }).run();
		expect(await look(B)).toBe(0);
		expect(await look(C)).toBe(1);
	});

	// regression: marked as seen first, a commit was lost when the panel ended before it was in line
	it('marks a commit as seen only together with its place in the line', async () => {
		db.run(
			sql`create trigger no_queue before insert on job_queue begin select raise(abort, 'cut'); end`
		);
		await expect(look(B)).rejects.toThrow();
		expect(getHookFor('app', 'shop', db)?.seenHead).toBe(A);
		db.run(sql`drop trigger no_queue`);
		expect(await look(B)).toBe(1);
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
		deployed(C, 'failed');
		expect(await look(C)).toBe(0);
		expect(state.started).toEqual([]);
	});

	it('goes on when a server does not answer', async () => {
		expect(await findMissedPushes(db, undefined, () => Promise.reject(new Error('down')))).toBe(0);
	});
});
