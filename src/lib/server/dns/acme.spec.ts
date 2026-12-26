import { expect, it, vi } from 'vitest';
import { createDb, runMigrations } from '../db/index.js';

vi.mock('#lib/server/config.js', async (importActual) => ({
	config: {
		...(await importActual<typeof import('../config.js')>()).config,
		APP_KEY: Buffer.alloc(32, 6).toString('base64')
	}
}));
import { accountKey } from './acme.js';

// audit 2026-12-26: two first orders at once made two keys; the address of one account ended up
// beside the key of the other, and every renewal was refused
it('gives two first orders at once the same account', async () => {
	const db = createDb(':memory:');
	runMigrations(db);
	const [a, b] = await Promise.all([accountKey('https://ca/', db), accountKey('https://ca/', db)]);
	expect(a).toBe(b);
	expect(await accountKey('https://ca/', db)).toBe(a);
	expect(await accountKey('https://other/', db)).not.toBe(a);
});
