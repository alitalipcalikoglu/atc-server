// audit 2026-12-23: an update of the panel that failed or was rolled back told nobody
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb, MIGRATIONS_FOLDER } from '../db/index.js';
import { getSetting, setSetting } from '../settings.js';
import type { AgentLike } from '../agent/client.js';
import { recentEvents } from './events.js';
import { renderText, type StoredText } from './text.js';
import { tellLastUpdate } from './panel-update.js';

const started = new Date('2026-12-24T10:00:00Z');
const later = (minutes: number) => new Date(started.getTime() + minutes * 60_000);
const agentSaying = (status: string, error: string | null = null) => {
	const asked: string[] = [];
	const agent = {
		call: (op: string) => {
			asked.push(op);
			return Promise.resolve({
				id: 'u1',
				status,
				phase: 'health',
				previous: null,
				release: null,
				error,
				at: null,
				log: []
			});
		}
	} as unknown as AgentLike;
	return { agent, asked };
};

describe('the end of an update of the panel', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = createDb(':memory:');
		migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
		setSetting(
			'update_state',
			{ id: 'u1', version: '9.9.9', startedAt: started.toISOString() },
			db
		);
	});
	const told = () =>
		recentEvents(10, db).map((e) => [
			e.kind,
			e.severity,
			renderText((JSON.parse(e.text ?? '{}') as Partial<StoredText>).title ?? e.title, 'en')
		]);

	it('tells a rolled back update once, with the reason of the installer', async () => {
		const { agent, asked } = agentSaying(
			'rolled_back',
			'new release failed the health check; previous release restored; database restored to its state before the update'
		);
		expect(await tellLastUpdate({ db, agent, now: later(5) })).toBe(true);
		expect(told()).toEqual([
			['panel.update', 'warning', 'The update of the panel to 9.9.9 was rolled back']
		]);
		expect(recentEvents(10, db)[0].body).toContain('database restored');
		// asked again a minute later: nothing is asked of the agent, nothing is said twice
		expect(await tellLastUpdate({ db, agent, now: later(6) })).toBe(true);
		expect(asked).toHaveLength(1);
		expect(told()).toHaveLength(1);
	});

	it('tells a failed update as critical and says nothing of one that ended well', async () => {
		await tellLastUpdate({
			db,
			agent: agentSaying('failed', 'no space left').agent,
			now: later(5)
		});
		expect(told()).toEqual([
			['panel.update', 'critical', 'The update of the panel to 9.9.9 failed']
		]);
		setSetting(
			'update_state',
			{ id: 'u2', version: '9.9.10', startedAt: started.toISOString() },
			db
		);
		expect(await tellLastUpdate({ db, agent: agentSaying('done').agent, now: later(5) })).toBe(
			true
		);
		expect(told()).toHaveLength(1);
		expect(getSetting('update_state', db)?.told).toBe(true);
	});

	it('waits for an update that still runs, and gives one up nothing is known of after a day', async () => {
		const running = agentSaying('running').agent;
		expect(await tellLastUpdate({ db, agent: running, now: later(5) })).toBe(false);
		expect(getSetting('update_state', db)?.told).toBeUndefined();
		const unknown = agentSaying('unknown').agent;
		expect(await tellLastUpdate({ db, agent: unknown, now: later(60) })).toBe(false);
		expect(await tellLastUpdate({ db, agent: unknown, now: later(25 * 60) })).toBe(true);
		expect(told()).toEqual([]);
	});
});
