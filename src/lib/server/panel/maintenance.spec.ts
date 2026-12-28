import { describe, expect, it } from 'vitest';
import {
	auditLog,
	backupRun,
	deploy,
	loginAttempt,
	metricSample,
	notificationChannel,
	notificationEvent,
	notificationOutbox
} from '#lib/server/db/schema.js';
import { registerMaintenance, runMaintenance, nightlySteps } from './maintenance.js';
import { capRows, DEPLOY_LOG_CUT, pruneRecords, recordStatus, trimDeployLogs } from './records.js';
import { DEFAULT_MAINTENANCE, DEFAULT_NIGHTLY } from '#lib/server/platform/maintenance-settings.js';
import { scheduledTasks, unschedule } from '#lib/server/platform/scheduler.js';
import { setSetting } from '#lib/server/settings.js';
import { sql } from 'drizzle-orm';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { dropDeploys } from '#lib/server/apps/deploy-records.js';
import { DEPLOY_LOG_TAIL, DEPLOY_LOGS_WHOLE, RECORD_KINDS } from '#lib/maintenance.js';
import { testDb } from '#lib/server/db/db-testing.js';

const NOW = new Date('2026-12-15T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function seeded() {
	const db = testDb();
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
	// regression: finished restores stay, but the page counted them among what goes
	it('removes of each kind as many rows as the page says', async () => {
		const db = seeded();
		db.update(backupRun)
			.set({ kind: 'restore' })
			.where(sql`id in (select id from backup_run order by started_at limit 1)`)
			.run();
		setSetting('maintenance', { ...DEFAULT_MAINTENANCE, backupRuns: 50 }, db);
		// (the finer samples behind the kept quarter hours go too, and are not counted)
		db.delete(metricSample)
			.where(sql`bucket != '15m'`)
			.run();
		for (const { kind, stale } of recordStatus(db, NOW))
			expect([kind, await pruneRecords(kind, db, NOW)]).toEqual([kind, stale]);
		expect(recordStatus(db, NOW).map((s) => s.stale)).toEqual(RECORD_KINDS.map(() => 0));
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
	// regression: events, deliveries and sign-in attempts were limited by age alone; a burst
	// inside the age (a task that reports every minute) had no bound
	it('keeps no more rows than the ceiling of a kind, and never drops an open alert', async () => {
		const db = testDb();
		const at = (i: number) => new Date(NOW.getTime() - (20 - i) * 60_000).toISOString();
		for (let i = 0; i < 20; i++)
			db.insert(notificationEvent)
				.values({
					kind: 'task.failed',
					key: `k${i}`,
					severity: 'warning',
					title: 't',
					body: '',
					state: i === 0 ? 'firing' : 'oneshot',
					firedAt: at(i)
				})
				.run();
		// twice the ceiling was written within the age: down to the ceiling, oldest first
		expect(await capRows(db, notificationEvent, 10, sql`state != 'firing'`, 'events')).toBe(9);
		const left = db.select().from(notificationEvent).all();
		expect(left.map((e) => e.key)).toEqual([
			'k0',
			...Array.from({ length: 10 }, (_, i) => `k${i + 10}`)
		]);
		// within the bound: nothing to do
		expect(await capRows(db, notificationEvent, 10, sql`state != 'firing'`, 'events')).toBe(0);
	});

	// regression: 50 logs of 512 KB for each app and site stayed in the database for good
	it('keeps the newest deploy logs whole and only the end of the older ones', async () => {
		const db = testDb();
		const long = `first line\n${'x'.repeat(DEPLOY_LOG_TAIL * 3)}\nthe outcome`;
		// the oldest first, as they are made: the newest has the highest id
		for (let i = DEPLOY_LOGS_WHOLE + 2; i >= 0; i--)
			db.insert(deploy)
				.values({
					targetKind: 'app',
					targetId: 'shop',
					kind: 'git',
					status: i === 0 ? 'running' : 'ok',
					actor: 'admin',
					startedAt: ago(i),
					log: i === DEPLOY_LOGS_WHOLE + 1 ? 'short' : long
				})
				.run();
		expect(await trimDeployLogs(db)).toBe(2);
		const logs = db
			.select()
			.from(deploy)
			.orderBy(sql`${deploy.id} desc`)
			.all()
			.map((d) => d.log);
		for (const whole of logs.slice(0, DEPLOY_LOGS_WHOLE)) expect(whole).toBe(long);
		expect(logs[DEPLOY_LOGS_WHOLE + 1]).toBe('short');
		for (const cut of [logs[DEPLOY_LOGS_WHOLE], logs[DEPLOY_LOGS_WHOLE + 2]]) {
			expect(cut.startsWith(DEPLOY_LOG_CUT)).toBe(true);
			expect(cut.endsWith('the outcome')).toBe(true);
			expect(cut.length).toBe(DEPLOY_LOG_CUT.length + DEPLOY_LOG_TAIL);
		}
		// a second night changes nothing
		expect(await trimDeployLogs(db)).toBe(0);
	});

	// regression: the deploys of a deleted site stayed for good, and a site made under the
	// same name later got them as its history, with a button to go back to a folder that is gone
	it('removes the deploy records of a site that is gone', async () => {
		const db = testDb();
		createSite(siteInput.parse({ name: 'Blog', domains: 'blog.test', kind: 'static' }), db);
		const add = (targetId: string, d: number) =>
			db
				.insert(deploy)
				.values({
					targetKind: 'site',
					targetId,
					kind: 'git',
					status: 'ok',
					actor: 'a',
					startedAt: ago(d)
				})
				.run();
		add('blog', 1);
		add('gone', 1);
		add('gone', 2);
		// the nightly run: what nothing is deployed to any more goes whole
		expect(await pruneRecords('deploys', db, NOW)).toBe(2);
		expect(
			db
				.select()
				.from(deploy)
				.all()
				.map((d) => d.targetId)
		).toEqual(['blog']);
		// and at once when the site is deleted
		expect(dropDeploys('site', 'blog', db)).toBe(1);
		expect(db.select().from(deploy).all()).toEqual([]);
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

	// regression: a kind that could not be pruned was a line in the log, night after night
	it('names the kinds that could not be pruned and still prunes the others', async () => {
		const db = seeded();
		setSetting('maintenance', { ...DEFAULT_MAINTENANCE, backupRuns: 50 }, db);
		db.$client.exec('drop table login_attempt');
		const failed: string[] = [];
		const r = await runMaintenance(db, NOW, failed);
		expect(failed).toHaveLength(1);
		expect(failed[0]).toMatch(/^loginAttempts: .*login_attempt/);
		expect(r.loginAttempts).toBe(0);
		// the kinds after it in the list were still pruned
		expect(r.backupRuns).toBe(2);
		// regression: the usage of apps and containers is no kind, and was told by nobody
		db.$client.exec('drop table usage_sample');
		failed.length = 0;
		await runMaintenance(db, NOW, failed);
		expect(failed.at(-1)).toMatch(/^usage: .*usage_sample/);
	});

	it('runs the night as steps that fail by name, none of them left out', () => {
		expect(Object.keys(nightlySteps())).toEqual([
			'records',
			'backup-views',
			'app-caches',
			'mail-score',
			'caddy-filter',
			'runtimes',
			'opened-backups',
			'visit-logs',
			'site-leftovers',
			'deploy-uploads',
			'self-samples',
			'sessions',
			'database',
			'reserve',
			'old-containers',
			'registry-accounts',
			'logs'
		]);
	});
});
