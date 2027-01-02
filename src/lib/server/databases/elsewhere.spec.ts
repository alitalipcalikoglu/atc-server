import { expect, it, vi } from 'vitest';
import * as m from '#lib/paraglide/messages.js';
import { takeDatabase } from '#lib/server/backup/backup-parts-run.js';
import { elsewhere, stillBecause } from './elsewhere.js';
import { createDatabase, databaseInput } from './rows.js';
import { database } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';

const agentWith = (state: string) => {
	const call = vi.fn((op: string) =>
		op === 'docker.container.inspect' ? Promise.resolve({ state }) : Promise.resolve({ ok: true })
	);
	return { call } as never as { call: typeof call } & Parameters<typeof elsewhere>[1];
};
const place = (more: object) => ({
	...{ containerName: 'atc-db-shop', movedTo: null, guard: null },
	...more
});
const GUARD = JSON.stringify({ tokenHash: 'a'.repeat(64), armed: true });

it('says when another server runs a database, or may', async () => {
	expect(await elsewhere(place({}), agentWith('exited'))).toBeNull();
	expect(await elsewhere(place({ guard: GUARD }), agentWith('running'))).toBeNull();
	expect(await elsewhere(place({ guard: GUARD }), agentWith('exited'))).toBe(m.db_guard_no_start());
	expect(await elsewhere(place({ movedTo: 'b' }), agentWith('running'))).toBe(
		m.db_moved_desc({ server: 'b' })
	);
	expect(stillBecause(place({}))).toBeNull();
});

// regression: one such database ended the whole backup, and one that had moved was started for it
it.each([{ guard: GUARD }, { movedTo: 'b' }])('is no reason to end a backup: %o', async (more) => {
	const db = testDb();
	const row = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
	// since the backup read its list
	db.update(database).set(more).run();
	const a = agentWith('exited');
	const mark = vi.fn();
	const run = { a, db, emit: () => undefined, signal: new AbortController().signal };
	await takeDatabase(
		run as never,
		{ mark, attempt: () => Promise.reject(new Error('not asked for')) } as never,
		row
	);
	expect(mark.mock.calls).toEqual([['db Shop: not started, another server may run it', 'failed']]);
	expect(a.call.mock.calls.map(([op]) => op)).toEqual(['docker.container.inspect']);
});
