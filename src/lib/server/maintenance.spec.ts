import { describe, expect, it } from 'vitest';
import { createDb, runMigrations } from './db/index.js';
import {
	auditLog,
	backupRun,
	loginAttempt,
	metricSample,
	notificationChannel,
	notificationEvent,
	notificationOutbox
} from './db/schema.js';
import {
	DEFAULT_MAINTENANCE,
	pruneRecords,
	recordStatus,
	registerMaintenance,
	runMaintenance
} from './maintenance.js';
import { DEFAULT_NIGHTLY } from './maintenance-settings.js';
import { scheduledTasks, unschedule } from './scheduler.js';
import { setSetting } from './settings.js';

const NOW = new Date('2026-12-15T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function seeded() {
	const db = createDb(':memory:');
	runMigrations(db);
	const ev = (state: 'firing' | 'resolved' | 'oneshot', firedAt: string) =>
		db
			.insert(notificationEvent)
			.values({
				kind: 'disk.high',
				key: `/${firedAt}`,
				severity: 'warning',
				title: 't',
				state,
				firedAt
			})
			.returning({ id: notificationEvent.id })
			.get().id;
	const stale = ev('resolved', ago(100));
	ev('oneshot', ago(1));
	ev('firing', ago(400)); // an open alert never expires
	db.insert(notificationChannel)
		.values({
			id: 'c',
			kind: 'webhook',
			name: 'c',
			configEnc: '',
			createdAt: ago(500),
			updatedAt: ago(500)
		})
		.run();
	db.insert(notificationOutbox)
		.values([
			{
				channelId: 'c',
				eventId: stale,
				payload: '{}',
				status: 'sent',
				nextAt: ago(100),
				createdAt: ago(100)
			},
			{
				channelId: 'c',
				eventId: stale,
				payload: '{}',
				status: 'pending',
				nextAt: ago(100),
				createdAt: ago(100)
			}
		])
		.run();
	db.insert(auditLog)
		.values([
			{ at: ago(400), actor: 'admin', action: 'x' },
			{ at: ago(10), actor: 'admin', action: 'y' }
		])
		.run();
	db.insert(loginAttempt)
		.values([
			{ at: ago(40), ip: '1.1.1.1', username: 'admin', ok: false },
			{ at: ago(1), ip: '1.1.1.1', username: 'admin', ok: true }
		])
		.run();
	const sample = (at: string, bucket: 'raw' | '15m') => ({
		at,
		bucket,
		cpuPct: 1,
		memUsed: 1,
		memTotal: 2,
		swapUsed: 0,
		load1: 0,
		netRx: 0,
		netTx: 0,
		diskRead: 0,
		diskWrite: 0,
		processes: 1
	});
	db.insert(metricSample)
		.values([sample(ago(40), '15m'), sample(ago(2), '15m'), sample(ago(40), 'raw')])
		.run();
	db.insert(backupRun)
		.values(
			Array.from({ length: 52 }, (_, i) => ({
				kind: 'files',
				trigger: 'manual' as const,
				status: 'ok' as const,
				startedAt: ago(52 - i)
			}))
		)
		.run();
	return db;
}

describe('maintenance', () => {
	it('reports counts, the oldest row and what a prune would remove per kind', () => {
		const db = seeded();
		setSetting(
			'maintenance',
			{
				...DEFAULT_MAINTENANCE,
				eventsDays: 90,
				outboxDays: 30,
				auditDays: 365,
				loginAttemptsDays: 30,
				backupRuns: 50,
				metricsDays: 30
			},
			db
		);
		const byKind = Object.fromEntries(recordStatus(db, NOW).map((s) => [s.kind, s]));
		expect(byKind.events).toMatchObject({ limit: 90, count: 3, stale: 1, oldest: ago(400) });
		expect(byKind.outbox).toMatchObject({ limit: 30, count: 2, stale: 1 });
		expect(byKind.audit).toMatchObject({ limit: 365, count: 2, stale: 1 });
		expect(byKind.loginAttempts).toMatchObject({ limit: 30, count: 2, stale: 1 });
		expect(byKind.backupRuns).toMatchObject({ limit: 50, count: 52, stale: 2 });
		expect(byKind.metrics).toMatchObject({ limit: 30, count: 2, stale: 1 });
	});
	it('prunes one kind and leaves open alerts, pending deliveries and fresh rows alone', async () => {
		const db = seeded();
		expect(await pruneRecords('events', db, NOW)).toBe(1);
		expect(
			db
				.select()
				.from(notificationEvent)
				.all()
				.map((e) => e.state)
		).toEqual(['oneshot', 'firing']);
		expect(await pruneRecords('outbox', db, NOW)).toBe(1);
		expect(
			db
				.select()
				.from(notificationOutbox)
				.all()
				.map((o) => o.status)
		).toEqual(['pending']);
	});
	it('runs at the time the setting says, also after it changed', () => {
		const db = seeded();
		const at = () => scheduledTasks().find((t) => t.name === 'maintenance.prune')?.expr;
		registerMaintenance(db);
		expect(at()).toBe('45 4 * * *');
		setSetting('nightly', { ...DEFAULT_NIGHTLY, maintenance: '02:05' }, db);
		registerMaintenance(db);
		expect(at()).toBe('5 2 * * *');
		unschedule('maintenance.prune');
	});
	it('runs every kind at once and honours changed limits', async () => {
		const db = seeded();
		setSetting(
			'maintenance',
			{
				...DEFAULT_MAINTENANCE,
				eventsDays: 7,
				outboxDays: 1,
				auditDays: 30,
				loginAttemptsDays: 1,
				backupRuns: 50,
				metricsDays: 7
			},
			db
		);
		expect(await runMaintenance(db, NOW)).toEqual({
			events: 1,
			outbox: 1,
			audit: 1,
			loginAttempts: 1,
			backupRuns: 2,
			deploys: 0,
			// the stale 15-minute sample and the old raw sample (raw rows live only hours)
			metrics: 2,
			uptime: 0
		});
		const after = recordStatus(db, NOW);
		expect(after.every((s) => s.stale === 0)).toBe(true);
	});
});
