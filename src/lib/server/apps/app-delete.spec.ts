import { describe, expect, it } from 'vitest';
import { app } from '#lib/server/db/schema.js';
import { inAppTurn } from './app-turn.js';
import { getApp } from '#lib/server/apps/apps.js';
import { destroyApp } from '#lib/server/apps/app-account.js';
import { testDb } from '#lib/server/db/db-testing.js';

function withApp() {
	const db = testDb();
	const now = new Date().toISOString();
	db.insert(app)
		.values({
			id: 'shop',
			name: 'Shop',
			user: 'app-shop',
			dir: '/srv/apps/shop',
			source: '{"kind":"archive"}',
			script: 'server.js',
			port: 4001,
			envEnc: '',
			recipe: '[]',
			maxMemory: '100M',
			createdAt: now,
			updatedAt: now
		})
		.run();
	return db;
}

/** An agent whose file delete runs until it is stopped. */
function slowAgent() {
	const calls: string[] = [];
	return {
		calls,
		call: (op: string, _p: unknown, o?: { signal?: AbortSignal }) => {
			calls.push(op);
			if (op === 'pm2.list') return Promise.resolve({ processes: [] });
			if (op !== 'fs.delete') return Promise.resolve({});
			return new Promise((_r, fail) =>
				o?.signal?.addEventListener('abort', () => fail(new Error('stopped')), { once: true })
			);
		}
	};
}

// deleting a big app ran in the request; as a job it can be stopped: what is left must stay usable
describe('app delete', () => {
	it('keeps the record when the delete is stopped while the files go, so it can be run again', async () => {
		const db = withApp();
		const a = slowAgent();
		const row = getApp('shop', db)!;
		const ac = new AbortController();
		const lines: string[] = [];
		const run = destroyApp(row, db, a as never, { emit: (l) => lines.push(l), signal: ac.signal });
		await new Promise((r) => setTimeout(r, 0));
		expect(a.calls).toContain('fs.delete');
		ac.abort();
		await expect(run).rejects.toThrow();
		expect(getApp('shop', db)).toBeDefined();
		expect(lines).toContain('deleting /srv/apps/shop');
	});

	// regression: a restart at work started the processes again after they had been removed
	it('waits for a restart under way before it takes the processes away', async () => {
		const db = withApp();
		const calls: string[] = [];
		const call = (op: string) => {
			calls.push(op);
			return Promise.resolve(op === 'pm2.list' ? { processes: [] } : {});
		};
		let end = () => undefined as void;
		const restart = inAppTurn('shop', () => new Promise<void>((r) => (end = r)));
		await new Promise((r) => setTimeout(r, 0));
		const gone = destroyApp(getApp('shop', db)!, db, { call } as never);
		await new Promise((r) => setTimeout(r, 5));
		expect(calls).toEqual([]);
		end();
		await Promise.all([restart, gone]);
		expect(calls[0]).toBe('pm2.list');
		expect(getApp('shop', db)).toBeUndefined();
	});

	it('removes the record once the files are gone', async () => {
		const db = withApp();
		const done = {
			call: (op: string) => Promise.resolve(op === 'pm2.list' ? { processes: [] } : {})
		};
		await destroyApp(getApp('shop', db)!, db, done as never);
		expect(getApp('shop', db)).toBeUndefined();
	});
});
