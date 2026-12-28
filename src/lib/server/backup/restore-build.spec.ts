import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { putBuild } from '#lib/server/backup/restore-docker.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { imageApp, stack } from '#lib/server/db/schema.js';
import { getImageApp, insertImageApp, settingsSchema } from '#lib/server/images/image-apps.js';

const source = { kind: 'git', url: 'https://git.test/acme/blog.git', branch: 'main' } as const;
const settings = (port: number) => settingsSchema.parse({ port });

describe('an app built from a repository, restored from a backup', () => {
	const archived = testDb();
	insertImageApp('blog', source, settings(3000), archived);
	const archive = { db: archived, secret: (v: string) => `here:${v}`, reveal: (v: string) => v };
	const context = () => {
		const db = testDb();
		const at = '2026-12-28T10:00:00.000Z';
		const row = { name: 'blog', dir: '/x/blog', createdAt: at, updatedAt: at };
		db.insert(stack).values(row).run();
		const wrote: unknown[] = [];
		const undo = { write: (_what: string, step: unknown) => wrote.push(step) };
		return { db, wrote, ctx: { archive, db, undo } as unknown as Parameters<typeof putBuild>[0] };
	};

	it('knows its repository again, its variables under the key of this server', () => {
		const { db, wrote, ctx } = context();
		putBuild(ctx, 'blog');
		expect(getImageApp('blog', db)?.envEnc).toMatch(/^here:/);
		expect(wrote).toEqual([{ op: 'delete', table: 'imageApp', key: 'blog' }]);
		putBuild(ctx, 'other');
		expect(wrote).toHaveLength(1);
	});

	it('keeps the record that is here already', () => {
		const { db, wrote, ctx } = context();
		db.delete(stack).where(eq(stack.name, 'blog')).run();
		insertImageApp('blog', source, settings(8080), db);
		putBuild(ctx, 'blog');
		expect(db.select().from(imageApp).all()).toMatchObject([{ port: 8080 }]);
		expect(wrote).toEqual([]);
	});
});
