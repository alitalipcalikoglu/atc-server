// What is read of the files of stacks beside other work: many at once, and never over newer news.
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { FS_REALPATH_MAX } from '#lib/shared/agent/ops/schemas.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { stack } from '#lib/server/db/schema.js';

const db = testDb();
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<object>()),
	getDb: () => db
}));
const here = vi.hoisted(() => ({ call: (...of: [op: string, p: unknown]): unknown => of }));
vi.mock('#lib/server/agent/client.js', async (importActual) => ({
	...(await importActual<object>()),
	agent: { call: (op: string, p: unknown) => here.call(op, p) }
}));
import { composeHashes, learnCopies } from './stacks.js';

// regression: one question to the agent for each installed app, at every load of the page
it('asks for the hashes of many files at once, and goes on without the ones it does not get', async () => {
	const asked: number[] = [];
	const call = ((_op: string, p: { paths: string[] }) => {
		asked.push(p.paths.length);
		if (asked.length === 2) return Promise.reject(new Error('busy'));
		return Promise.resolve({ hashes: p.paths.map((x) => (x.includes('/s3/') ? null : `h${x}`)) });
	}) as unknown as AgentLike['call'];
	const rows = Array.from({ length: 2 * FS_REALPATH_MAX + 1 }, (_, i) => ({
		name: `s${i}`,
		dir: `/srv/s${i}`
	}));
	const got = await composeHashes(rows, { call });
	expect(asked).toEqual([FS_REALPATH_MAX, FS_REALPATH_MAX, 1]);
	expect(got.get('s1')).toBe('h/srv/s1/compose.yaml');
	expect(got.has('s3')).toBe(false);
	expect(got.size).toBe(FS_REALPATH_MAX);
});

// regression: the answer of a slow read was of the file before, and was kept over the one of a start
it('keeps nothing of a file that was written anew while it was read', async () => {
	const add = (name: string) => {
		const row = { name, dir: `/srv/${name}`, createdAt: 'a', updatedAt: 'a' };
		db.insert(stack).values(row).run();
		return db.select().from(stack).where(eq(stack.name, name)).get()!;
	};
	let answer = (): void => undefined;
	here.call = () =>
		new Promise((r) => {
			answer = () => r({ ok: true, output: JSON.stringify({ services: { web: {} } }) });
		});
	const copies = (name: string) =>
		db.select().from(stack).where(eq(stack.name, name)).get()!.copies;
	learnCopies(add('calm'));
	answer();
	await vi.waitFor(() => expect(copies('calm')).toBe('{"web":1}'));
	learnCopies(add('busy'));
	db.update(stack).set({ updatedAt: 'b' }).where(eq(stack.name, 'busy')).run();
	answer();
	await new Promise((r) => setTimeout(r, 20));
	expect(copies('busy')).toBeNull();
});
