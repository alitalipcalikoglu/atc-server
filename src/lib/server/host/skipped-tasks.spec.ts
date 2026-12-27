import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { task } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { runSkippedTasks } from './task-runs.js';

// regression: the clocks go from 02:00 to 03:00 one night a year, and what was due at 02:30 did not
// run until the next day: systemd waits for the time of day
describe('tasks of an hour the clocks jumped over', () => {
	beforeEach(() => vi.stubEnv('TZ', 'Europe/Berlin'));
	afterEach(() => vi.unstubAllEnvs());

	it('run right after the jump, but not what runs often or is due anyway', async () => {
		const db = testDb();
		const add = (id: string, schedule: string, enabled = true) =>
			db
				.insert(task)
				.values({
					id,
					name: id,
					command: 'true',
					user: 'root',
					cwd: '/',
					schedule,
					timeoutMin: 1,
					enabled,
					createdAt: '2027-01-01T00:00:00Z',
					updatedAt: '2027-01-01T00:00:00Z'
				})
				.run();
		add('night', '30 2 * * *');
		add('off', '30 2 * * *', false);
		add('often', '*/15 * * * *');
		add('both', '0 2,3 * * *');
		add('later', '0 4 * * *');
		const started: string[] = [];
		const look = (at: string) =>
			runSkippedTasks(new Date(at), db, (row) => Promise.resolve(void started.push(row.id)));
		expect(await look('2027-03-27T02:00:00Z')).toBe(0);
		expect(await look('2027-03-28T01:00:00Z')).toBe(1);
		expect(await look('2027-03-28T01:30:00Z')).toBe(0);
		expect(started).toEqual(['night']);
	});
});
