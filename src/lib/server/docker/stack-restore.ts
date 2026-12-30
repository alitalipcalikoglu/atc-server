// The record of a stack, as a restore writes it.
import type { DbOrTx } from '#lib/server/db/index.js';
import { stack } from '#lib/server/db/schema.js';

export const insertStack = (t: DbOrTx, row: typeof stack.$inferInsert): void =>
	void t.insert(stack).values(row).run();
