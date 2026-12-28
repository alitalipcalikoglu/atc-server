import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDb } from '../db/index.js';
import { notificationChannel, notificationOutbox } from '../db/schema.js';
import {
	fire,
	tellDamagedFilters,
	matchingChannels,
	notify,
	resolve,
	resolveMissing,
	openEvents,
	openAlertCount,
	clearEvents,
	getRules,
	repeatOpen,
	silence
} from './events.js';
import { digest } from './digest.js';
import { nextRetry, processOutbox, requeueMissed, type Sender } from './outbox.js';
import { setSetting } from '../settings.js';
import type { Message } from '#lib/shared/notify.js';
import { testDb } from '#lib/server/db/db-testing.js';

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
		db = testDb();
		channel(db, 'all');
		channel(db, 'critical-only', { minSeverity: 'critical' });
		channel(db, 'deploys', { events: '["deploy.finished"]' });
		channel(db, 'off', { enabled: false });
	});

	// regression: an alert that goes on could not be told to stop its reminders
	it('sends no reminder of an alert that was silenced, until it gets worse or comes back', () => {
		const input = { severity: 'warning' as const, title: 'the disk is filling' };
		const { event } = fire('disk.high', '/', input, { db, now: () => t0 });
		silence(event.id, true, db, at(1));
		expect(openAlertCount(db)).toBe(0);
		expect(openEvents(db)).toHaveLength(1);
		expect(repeatOpen({ db, now: () => at(60 * 24 * 3) })).toBe(0);
		expect(fire('disk.high', '/', input, { db, now: () => at(60 * 24 * 3) }).announced).toBe(false);
		const worse = { severity: 'critical' as const, title: 'the disk is full' };
		expect(fire('disk.high', '/', worse, { db, now: () => at(60 * 24 * 3) })).toMatchObject({
			announced: true,
			event: { silencedAt: null }
		});
		silence(event.id, true, db);
		silence(event.id, false, db);
		expect(openAlertCount(db)).toBe(1);
		silence(event.id, true, db);
		resolve('disk.high', '/', { title: 'fine again' }, { db });
		expect(fire('disk.high', '/', input, { db }).event.silencedAt).toBeNull();
	});

	// regression: a clock that had been ahead held every reminder back until that date
	it('reminds of an alert that was told "in the future"', () => {
		fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: 'x' },
			{ db, now: () => at(60 * 24 * 60) }
		);
		expect(repeatOpen({ db, now: () => t0 })).toBe(1);
		expect(repeatOpen({ db, now: () => at(1) })).toBe(0);
	});

	// regression: the event was written, then its deliveries; an error between the two left
	// an alert in the list that no channel was ever told of, and the rule did not fire it again
	it('writes an event and its deliveries together, or neither', () => {
		channel(db, 'hook');
		db.$client.exec(
			`create trigger outbox_down before insert on notification_outbox
			 begin select raise(abort, 'disk I/O error'); end`
		);
		const input = { severity: 'warning' as const, title: 'the disk is full' };
		expect(() => fire('disk.high', '/', input, { db })).toThrow(/disk I\/O error/);
		expect(() => notify('deploy.finished', input, { db })).toThrow(/disk I\/O error/);
		expect(openEvents(db)).toEqual([]);
		expect(db.$client.prepare('select count(*) as n from notification_event').get()).toEqual({
			n: 0
		});
		db.$client.exec('drop trigger outbox_down');
		// the next look of the rule opens it, and this time it is sent
		expect(fire('disk.high', '/', input, { db }).announced).toBe(true);
		db.$client.exec(
			`create trigger outbox_down before insert on notification_outbox
			 begin select raise(abort, 'disk I/O error'); end`
		);
		// a recovery that cannot be sent leaves the alert open, to be closed at the next look
		expect(() => resolve('disk.high', '/', { title: 'room again' }, { db })).toThrow();
		expect(openEvents(db).map((e) => e.kind)).toEqual(['disk.high']);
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

	// one damaged filter stopped the messages of every channel once; taken as "all" after that, it
	// sent out what nobody had chosen
	it('sends a channel with an unreadable filter nothing but the alert about it', () => {
		const channels = db.select().from(notificationChannel).all();
		const damaged = channels.map((c) => ({ ...c, events: c.id === 'all' ? '{broken' : c.events }));
		expect(
			matchingChannels(damaged, { kind: 'service.failed', severity: 'critical' }).map((c) => c.id)
		).toEqual(['critical-only']);

		db.update(notificationChannel)
			.set({ events: '{broken' })
			.where(eq(notificationChannel.id, 'all'))
			.run();
		const open = () => openEvents(db).filter((e) => e.kind === 'notify.undelivered');
		tellDamagedFilters({ db, now: () => at(0) });
		tellDamagedFilters({ db, now: () => at(5) });
		expect(open()).toHaveLength(1);
		expect(open()[0]).toMatchObject({ key: 'filter:all', severity: 'critical' });
		expect(
			outbox(db)
				.map((r) => r.channelId)
				.sort()
		).toEqual(['all', 'critical-only']);
		// chosen again
		db.update(notificationChannel)
			.set({ events: '["*"]' })
			.where(eq(notificationChannel.id, 'all'))
			.run();
		tellDamagedFilters({ db, now: () => at(10) });
		expect(open()).toEqual([]);
	});

	// regression: only what was queued from then on went by the choice of today
	it('asks the choice of a channel again before it sends what waits', async () => {
		const got: string[] = [];
		const send: Sender = (c, m) => {
			if (c.id === 'all') got.push(...(m.digest ?? [m]).map((x) => x.key || x.kind));
			return Promise.resolve({ ok: true as const });
		};
		const choose = (events: string) =>
			db.update(notificationChannel).set({ events }).where(eq(notificationChannel.id, 'all')).run();
		const mine = () => outbox(db).filter((r) => r.channelId === 'all');
		const input = { severity: 'warning' as const, title: 'x' };
		fire('disk.high', '/', input, { db, now: () => at(0) });
		fire('cpu.high', 'cpu', input, { db, now: () => at(0) });
		choose('["cpu.high"]');
		await processOutbox(send, { db, now: () => at(1) });
		expect(got).toEqual(['cpu']);
		expect(mine().map((r) => r.status)).toEqual(['sent']);

		// a choice that does not read: nothing goes, and it is not lost
		fire('memory.high', 'mem', input, { db, now: () => at(2) });
		choose('["*"]');
		fire('service.failed', 'nginx', input, { db, now: () => at(2) });
		choose('{broken');
		await processOutbox(send, { db, now: () => at(3) });
		expect(got).toEqual(['cpu']);
		expect(mine().map((r) => r.status)).toEqual(['sent', 'pending']);
		choose('["*"]');
		await processOutbox(send, { db, now: () => at(20) });
		expect(got).toEqual(['cpu', 'nginx']);

		// one that died is chosen again too when it is tried once more, and nothing waits for ever
		fire('dns.down', 'dns', input, { db, now: () => at(21) });
		db.$client
			.prepare(`update notification_outbox set status = 'dead' where status = 'pending'`)
			.run();
		requeueMissed(db, 'all', at(22));
		choose('["cpu.high"]');
		await processOutbox(send, { db, now: () => at(23) });
		fire('cpu.high', 'cpu2', input, { db, now: () => at(24) });
		choose('{broken');
		await processOutbox(send, { db, now: () => at(24 + 25 * 60) });
		expect(got).toEqual(['cpu', 'nginx']);
		expect(mine().filter((r) => r.status !== 'sent')).toEqual([]);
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

	// regression: who was told of a critical alert never heard that it was over
	it('tells the end of an alert to every channel the alert went to', () => {
		const ends = (severity: 'warning' | 'critical') => {
			const now = () => new Date('2026-12-19T12:00:00Z');
			fire('disk.high', `/${severity}`, { severity, title: 't', body: '' }, { db, now });
			db.delete(notificationOutbox).run();
			resolve('disk.high', `/${severity}`, { title: 'ok' }, { db, now });
			const rows = db.select().from(notificationOutbox).all();
			// it is looked at again when it is sent
			const all = db.select().from(notificationChannel).all();
			for (const r of rows)
				expect(
					matchingChannels(
						all.filter((c) => c.id === r.channelId),
						JSON.parse(r.payload) as Message
					)
				).toHaveLength(1);
			return rows.map((r) => r.channelId);
		};
		expect(ends('critical')).toEqual(['all', 'critical-only']);
		expect(ends('warning')).toEqual(['all']);
	});

	// regression: a disk around its critical share was told as critical at each crossing
	it('tells once that an alert became critical, however often it goes down and up', () => {
		const told = (['warning', 'critical', 'warning', 'critical', 'warning'] as const).map(
			(severity, i) =>
				fire('disk.high', '/', { severity, title: 't' }, { db, now: () => at(i) }).announced
		);
		expect(told).toEqual([true, true, false, false, false]);
		// its end goes to whoever heard of the critical one
		expect(openEvents(db)[0].severity).toBe('critical');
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

	// regression: messages a channel could not deliver died after seven hours of retries and
	// whoever relied on that channel alone heard nothing
	it('tells the other channels of one that cannot deliver, and sends what it missed when it is back', async () => {
		channel(db, 'mail');
		const got: Record<string, string[]> = {};
		let mailWorks = false;
		const send: Sender = (c, m) => {
			if (c.id === 'mail' && !mailWorks)
				return Promise.resolve({ ok: false, error: 'mailbox unavailable', permanent: true });
			(got[c.id] ??= []).push(...(m.digest ?? [m]).map((x) => `${x.kind}:${x.state}`));
			return Promise.resolve({ ok: true });
		};
		const input = { severity: 'warning' as const, title: 'the disk is full' };
		fire('disk.high', '/', input, { db, now: () => at(0) });
		expect((await processOutbox(send, { db, now: () => at(1) })).dead).toBe(1);
		const alert = openEvents(db).find((e) => e.kind === 'notify.undelivered')!;
		expect(alert.key).toBe('mail');
		expect(JSON.parse(alert.data)).toMatchObject({ name: 'mail', dead: 1 });
		// told to the others, not to the channel that cannot deliver: it would only die there too
		const told = outbox(db).filter((r) => r.eventId === alert.id);
		expect(told.map((r) => r.channelId).sort()).toEqual(['all']);
		await processOutbox(send, { db, now: () => at(2) });
		expect(got.all).toEqual(['disk.high:firing', 'notify.undelivered:firing']);
		expect(got.mail).toBeUndefined();
		// a second message dies: the same alert, not a second one
		fire('service.failed', 'nginx', { ...input, title: 'nginx failed' }, { db, now: () => at(3) });
		await processOutbox(send, { db, now: () => at(4) });
		expect(openEvents(db).filter((e) => e.kind === 'notify.undelivered')).toHaveLength(1);
		// the channel is mended: its next message goes through, the alert closes and what it
		// missed within the day is sent after all
		mailWorks = true;
		fire('cpu.high', 'cpu', { ...input, title: 'the processor is busy' }, { db, now: () => at(5) });
		await processOutbox(send, { db, now: () => at(6) });
		expect(openEvents(db).some((e) => e.kind === 'notify.undelivered')).toBe(false);
		await processOutbox(send, { db, now: () => at(7) });
		expect(got.mail.sort()).toEqual([
			'cpu.high:firing',
			'disk.high:firing',
			'notify.undelivered:resolved',
			'service.failed:firing'
		]);
		expect(outbox(db).filter((r) => r.status === 'dead')).toEqual([]);
	});

	it('says nothing of a test that failed, of a channel that is off or of one that was removed', async () => {
		channel(db, 'mail');
		const broken: Sender = () => Promise.resolve({ ok: false, error: 'boom', permanent: true });
		notify('test', { severity: 'info', title: 'a test' }, { db, now: () => at(0) });
		await processOutbox(broken, { db, now: () => at(1) });
		expect(openEvents(db)).toEqual([]);
		// the rows of a channel that is switched off die by themselves: nobody waits for them
		fire('disk.high', '/', { severity: 'warning', title: 'full' }, { db, now: () => at(2) });
		db.update(notificationChannel).set({ enabled: false }).run();
		await processOutbox(broken, { db, now: () => at(3) });
		expect(openEvents(db).map((e) => e.kind)).toEqual(['disk.high']);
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
