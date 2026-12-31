import { describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { createApp, getApp } from '#lib/server/apps/apps.js';
import { destroyApp } from '#lib/server/apps/app-account.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { createDatabase, databaseInput } from '#lib/server/databases/rows.js';
import { deleteDump, listDumps } from '#lib/server/databases/dumps.js';
import { dbDump } from '#lib/server/db/schema.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { removeMirror } from '#lib/server/git/git-access.js';
import { removeGone } from './remove-files.js';
import { testDb } from '#lib/server/db/db-testing.js';

/** An agent whose delete ends as told; everything else works. */
const agentWhere = (deleting: () => Promise<unknown>) => {
	const deleted: string[] = [];
	const agent = {
		call: (op: string, params: { paths?: string[] }) => {
			if (op !== 'fs.delete') return Promise.resolve({ ok: true, processes: [] });
			deleted.push(...params.paths!);
			return deleting();
		}
	} as unknown as AgentLike;
	return { agent, deleted };
};
const refused = () => Promise.reject(new AgentError('exec_failed', 'EIO: i/o error, unlink'));
const gone = () => Promise.reject(new AgentError('not_found', 'no such file'));
const done = () => Promise.resolve({ ok: true });

// A delete that failed was taken for one that had nothing to do: the record went, the files stayed
// where no page showed them, and the admin believed the room was free.
describe('deleting what a record stands for', () => {
	it('takes only "not there" for gone', async () => {
		await expect(removeGone(agentWhere(done).agent, '/x', { recursive: true })).resolves.toBe(
			undefined
		);
		await expect(removeGone(agentWhere(gone).agent, '/x', { recursive: true })).resolves.toBe(
			undefined
		);
		await expect(removeGone(agentWhere(refused).agent, '/x', { recursive: true })).rejects.toThrow(
			'EIO'
		);
		await expect(removeMirror('shop', agentWhere(refused).agent)).rejects.toThrow('EIO');
		await expect(removeMirror('shop', agentWhere(gone).agent)).resolves.toBe(undefined);
	});

	it('keeps the record of an app whose folder could not be deleted', async () => {
		const db = testDb();
		const row = createApp(appInput.parse({ name: 'Shop', source: { kind: 'archive' } }), db);
		await expect(destroyApp(row, db, agentWhere(refused).agent)).rejects.toThrow('EIO');
		expect(getApp(row.id, db)).toBeDefined();
		// tried again, with the disk well: the work is finished
		const again = agentWhere(gone);
		await destroyApp(row, db, again.agent);
		expect(again.deleted).toEqual([row.dir]);
		expect(getApp(row.id, db)).toBeUndefined();
	});

	it('keeps the record of a dump whose file could not be deleted', async () => {
		const db = testDb();
		const base = createDatabase(databaseInput.parse({ name: 'Shop', engine: 'postgres' }), db);
		const dump = db
			.insert(dbDump)
			.values({
				databaseId: base.id,
				path: '/var/lib/atc-server/dumps/shop/a.dump',
				status: 'ok',
				createdAt: '2026-12-24T00:00:00.000Z'
			})
			.returning()
			.get();
		await expect(deleteDump(dump, db, agentWhere(refused).agent)).rejects.toThrow('EIO');
		expect(listDumps(base.id, 10, db)).toHaveLength(1);
		await deleteDump(dump, db, agentWhere(gone).agent);
		expect(listDumps(base.id, 10, db)).toHaveLength(0);
	});
});
