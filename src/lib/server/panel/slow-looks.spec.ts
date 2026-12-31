import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';

const state = vi.hoisted(() => ({ db: null as Db | null }));
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));

import { testDb } from '#lib/server/db/db-testing.js';
import { fire, getRules, isOpen } from '#lib/server/notify/events.js';
import { evaluateReboot } from '#lib/server/notify/rules.js';
import { forgetOpenLooks, OPEN_LOOK_MS, openLooks } from './slow-looks.js';

let db: Db;
beforeEach(() => {
	state.db = db = testDb();
	forgetOpenLooks();
});

// regression: the server had been restarted, and the alert that asked for it stayed open until the
// next hourly look; people closed it by hand
describe('what is looked at once an hour', () => {
	const seen: string[] = [];
	const looks = (required: boolean) => ({
		certs: () => void seen.push('certs'),
		updates: () => {
			seen.push('updates');
			evaluateReboot(required, getRules(db), { db });
		},
		backups: () => void seen.push('backups'),
		clock: () => void seen.push('clock')
	});
	beforeEach(() => void (seen.length = 0));

	it('is looked at right after the start of the panel where an alert is open', async () => {
		evaluateReboot(true, getRules(db), { db });
		await openLooks(0, looks(false), () => true);
		expect(seen).toEqual(['updates']);
		expect(isOpen('reboot.required', 'server', db)).toBe(false);
		await openLooks(OPEN_LOOK_MS, looks(false), () => true);
		expect(seen).toEqual(['updates']);
	});

	it('is looked at again every ten minutes while it stays open, and not without the agent', async () => {
		fire('backup.missed', 'r', { severity: 'critical', title: 'late' }, { db });
		evaluateReboot(true, getRules(db), { db });
		await openLooks(0, looks(true), () => false);
		expect(seen).toEqual([]);
		for (let min = 0; min <= 20; min++) await openLooks(min * 60_000, looks(true), () => true);
		expect(seen.filter((s) => s === 'updates')).toHaveLength(3);
		expect(seen.filter((s) => s === 'backups')).toHaveLength(3);
		expect(seen).not.toContain('certs');
	});
});
