import { beforeEach, describe, expect, it } from 'vitest';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createDb, MIGRATIONS_FOLDER } from '../db/index.js';
import { notificationChannel, notificationOutbox } from '../db/schema.js';
import {
	fire,
	matchingChannels,
	notify,
	resolve,
	resolveMissing,
	openEvents,
	openAlertCount,
	clearEvents,
	getRules
} from './events.js';
import { digest, nextRetry, processOutbox, type Sender } from './outbox.js';
import { setSetting } from '../settings.js';
import type { Message } from '#lib/shared/notify.js';

const t0 = new Date('2026-12-14T10:00:00Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

function channel(
	db: ReturnType<typeof createDb>,
	id: string,
	patch: Partial<typeof notificationChannel.$inferInsert> = {}
) {
	db.insert(notificationChannel)
		.values({
			id,
			kind: 'webhook',
			name: id,
			configEnc: 'x',
			createdAt: t0.toISOString(),
			updatedAt: t0.toISOString(),
			...patch
		})
		.run();
}
const outbox = (db: ReturnType<typeof createDb>) => db.select().from(notificationOutbox).all();

describe('notification events', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = createDb(':memory:');
		migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
		channel(db, 'all');
		channel(db, 'critical-only', { minSeverity: 'critical' });
		channel(db, 'deploys', { events: '["deploy.finished"]' });
		channel(db, 'off', { enabled: false });
	});

	it('clearing the history takes the waiting deliveries of settled events too', () => {
		fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: 'Disk / at 91%' },
			{ db, now: () => at(0) }
		);
		notify(
			'deploy.finished',
			{ key: 'a', severity: 'info', title: 'Deployed' },
			{ db, now: () => at(1) }
		);
		const open = outbox(db).filter((r) => r.channelId === 'all').length;
		expect(open).toBe(2);
		// a waiting row of an event removed earlier
		db.$client
			.prepare(
				`update notification_outbox set event_id = null where id = (select max(id) from notification_outbox)`
			)
			.run();
		expect(clearEvents(db)).toBe(1);
		const left = outbox(db);
		// only the open alert's delivery stays, still waiting to be sent
		expect(left).toHaveLength(1);
		expect(left[0]).toMatchObject({ status: 'pending' });
		expect(openAlertCount(db)).toBe(1);
	});

	it('does not send, and stops counting, deliveries whose event was removed', async () => {
		fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: 'Disk / at 91%' },
			{ db, now: () => at(0) }
		);
		db.$client.prepare(`update notification_outbox set event_id = null`).run();
		const sent: Message[] = [];
		const send: Sender = (_c, m) => (sent.push(m), Promise.resolve({ ok: true as const }));
		await processOutbox(send, { db, now: () => at(5) });
		expect(sent).toHaveLength(0);
		expect(outbox(db)).toHaveLength(0);
	});

	// review (whole-project analysis): one damaged filter stopped the messages of every channel
	it('takes an unreadable event filter as all kinds', () => {
		const channels = db.select().from(notificationChannel).all();
		const damaged = channels.map((c) => ({ ...c, events: c.id === 'all' ? '{broken' : c.events }));
		expect(
			matchingChannels(damaged, { kind: 'disk.high', severity: 'warning' }).map((c) => c.id)
		).toEqual(['all']);
	});

	it('filters channels by kind and severity', () => {
		const channels = db.select().from(notificationChannel).all();
		expect(
			matchingChannels(channels, { kind: 'disk.high', severity: 'warning' }).map((c) => c.id)
		).toEqual(['all']);
		expect(
			matchingChannels(channels, { kind: 'disk.high', severity: 'critical' }).map((c) => c.id)
		).toEqual(['all', 'critical-only']);
		expect(
			matchingChannels(channels, { kind: 'deploy.finished', severity: 'info' }).map((c) => c.id)
		).toEqual(['all', 'deploys']);
	});

	it('fires once, repeats after the interval, escalates, and pairs the recovery', () => {
		setSetting('notify_rules', { ...getRules(db), repeatMinutes: 60 }, db);
		const a = fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: 'Disk / at 91%' },
			{ db, now: () => at(0) }
		);
		expect(a.announced).toBe(true);
		expect(outbox(db)).toHaveLength(1);
		const b = fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: 'Disk / at 92%' },
			{ db, now: () => at(10) }
		);
		expect(b.announced).toBe(false);
		expect(b.event.count).toBe(2);
		expect(outbox(db)).toHaveLength(1);
		const c = fire(
			'disk.high',
			'/',
			{ severity: 'critical', title: 'Disk / at 97%' },
			{ db, now: () => at(20) }
		);
		expect(c.announced).toBe(true); // escalation
		expect(outbox(db)).toHaveLength(3); // all + critical-only
		const d = fire(
			'disk.high',
			'/',
			{ severity: 'critical', title: 'Disk / at 97%' },
			{ db, now: () => at(85) }
		);
		expect(d.announced).toBe(true); // repeat after 60 min since the last announcement at +20
		expect(openEvents(db)).toHaveLength(1);
		expect(openAlertCount(db)).toBe(1); // the app icon badge
		const r = resolve('disk.high', '/', { title: 'Disk / back to 70%' }, { db, now: () => at(90) });
		expect(r?.state).toBe('resolved');
		const last = outbox(db).at(-1)!;
		expect(JSON.parse(last.payload)).toMatchObject({
			state: 'resolved',
			severity: 'info',
			title: 'Disk / back to 70%'
		});
		expect(resolve('disk.high', '/', { title: 'again' }, { db })).toBeNull();
		expect(openEvents(db)).toHaveLength(0);
		expect(openAlertCount(db)).toBe(0);
	});

	it('resolves events whose key disappeared and records one-shots', () => {
		fire(
			'service.failed',
			'nginx',
			{ severity: 'critical', title: 'nginx failed' },
			{ db, now: () => at(0) }
		);
		fire(
			'service.failed',
			'redis',
			{ severity: 'critical', title: 'redis failed' },
			{ db, now: () => at(0) }
		);
		resolveMissing('service.failed', ['redis'], (k) => `${k} ok`, { db, now: () => at(1) });
		expect(openEvents(db).map((e) => e.key)).toEqual(['redis']);
		const e = notify(
			'deploy.finished',
			{ severity: 'info', title: 'shop deployed', key: 'shop' },
			{ db, now: () => at(2) }
		);
		expect(e.state).toBe('oneshot');
		expect(
			outbox(db)
				.filter((o) => o.eventId === e.id)
				.map((o) => o.channelId)
		).toEqual(['all', 'deploys']);
	});

	it('delivers the outbox with retries, digests and dead letters', async () => {
		for (let i = 0; i < 5; i++)
			notify('test', { severity: 'info', title: `t${i}` }, { db, now: () => at(0) });
		const sent: { channel: string; message: Message }[] = [];
		let fail = true;
		const send: Sender = async (c, m) => {
			await Promise.resolve();
			sent.push({ channel: c.id, message: m });
			if (c.id === 'all' && fail) return { ok: false, error: 'boom' };
			if (c.id === 'deploys') return { ok: false, error: 'gone', permanent: true };
			return { ok: true };
		};
		// only "all" matches kind test (deploys filters it out), so 5 rows for one channel → one digest
		let r = await processOutbox(send, { db, now: () => at(1) });
		expect(r).toEqual({ sent: 0, failed: 5, dead: 0 });
		expect(sent).toHaveLength(1);
		expect(sent[0].message.digest).toHaveLength(5);
		expect(sent[0].message.body).toContain('• t4');
		// not due yet
		expect(await processOutbox(send, { db, now: () => at(1.5) })).toEqual({
			sent: 0,
			failed: 0,
			dead: 0
		});
		fail = false;
		r = await processOutbox(send, { db, now: () => at(3) });
		expect(r.sent).toBe(5);
		const ch = db
			.select()
			.from(notificationChannel)
			.all()
			.find((c) => c.id === 'all')!;
		expect(ch.lastOkAt).toBe(at(3).toISOString());
		expect(ch.lastError).toBeNull();
		expect(nextRetry(5, t0)?.toISOString()).toBe(at(360).toISOString());
		expect(nextRetry(6, t0)).toBeNull();
		expect(
			digest([
				{
					kind: 'test',
					key: '',
					severity: 'info',
					state: 'oneshot',
					title: 'x',
					body: '',
					data: {},
					at: ''
				}
			]).title
		).toBe('x');
	});
});
