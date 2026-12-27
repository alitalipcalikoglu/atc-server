import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { createDb, runMigrations } from '../db/index.js';
import { secondFactorLock, user } from '../db/schema.js';
import {
	clearSecondFactor,
	countSecondFactor,
	DAY_LIMIT,
	DAY_WINDOW_MS,
	reserveSecondFactor,
	secondFactorWait
} from './second-factor-lock.js';

const dir = mkdtempSync(join(tmpdir(), 'second-factor-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const HOUR = 3600_000;

// regression: five wrong codes every five minutes went on for ever; then the count of a day was kept in
// memory, and every restart of the panel gave twenty new guesses
it('locks the codes of an account at the twentieth wrong one of a day, across restarts', () => {
	const file = join(dir, 'panel.db');
	let db = createDb(file);
	runMigrations(db);
	const at = new Date().toISOString();
	const { id } = db
		.insert(user)
		.values({ username: 'admin', passwordHash: 'x', createdAt: at, updatedAt: at })
		.returning()
		.get();
	const restart = () => {
		db.$client.close();
		db = createDb(file);
	};
	const t0 = Date.now();
	for (let i = 0; i < DAY_LIMIT - 1; i++) countSecondFactor(id, db, t0 + i * 360_000);
	restart();
	expect(secondFactorWait(id, db, t0 + 2 * HOUR)).toBe(0);
	countSecondFactor(id, db, t0 + 2 * HOUR);
	restart();
	expect(secondFactorWait(id, db, t0 + 13 * HOUR)).toBe(HOUR / 1000);
	expect(secondFactorWait(id, db, t0 + 15 * HOUR)).toBe(0);

	// what is older than a day does not count
	clearSecondFactor(id, db);
	for (let i = 0; i < DAY_LIMIT - 1; i++) countSecondFactor(id, db, t0);
	countSecondFactor(id, db, t0 + DAY_WINDOW_MS + 1);
	expect(secondFactorWait(id, db, t0 + DAY_WINDOW_MS + 1)).toBe(0);
	clearSecondFactor(id, db);
	for (let i = 0; i < DAY_LIMIT - 1; i++) countSecondFactor(id, db, t0);
	const place = reserveSecondFactor(id, db, t0)!;
	expect(reserveSecondFactor(id, db, t0)).toBeNull();
	place();
	reserveSecondFactor(id, db, t0)!();
	clearSecondFactor(id, db);
	expect(db.select().from(secondFactorLock).all()).toEqual([]);
	db.$client.close();
});
