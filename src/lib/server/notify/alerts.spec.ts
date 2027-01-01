// What used to go wrong silently: alerts told once and never again, an agent that was down from the
// start, a service list that could not be read, a late backup, time the panel was off.
import { beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '#lib/server/db/index.js';
import {
	notificationChannel,
	notificationEvent,
	notificationOutbox
} from '#lib/server/db/schema.js';
import { setSetting, settingSchemas } from '#lib/server/settings.js';
import { dbLedger } from '#lib/server/platform/schedule-ledger.js';
import { tellDowntime } from './downtime.js';
import { enqueue, fire, openEvents, repeatOpen, resolve, sendAt } from './events.js';
import {
	evaluateAgent,
	evaluateBackups,
	evaluateReboot,
	evaluateUpdates,
	evaluateServices
} from '#lib/server/notify/rules.js';
import { getRules } from './events.js';
import { recentEvents, testDb } from '#lib/server/db/db-testing.js';

let db: Db;
const at = (iso: string) => () => new Date(iso);
const open = () => openEvents(db).map((e) => `${e.kind}:${e.key}`);
const sent = () => db.select().from(notificationOutbox).all();
beforeEach(() => {
	db = testDb();
	db.insert(notificationChannel)
		.values({
			id: 'c',
			kind: 'webhook',
			name: 'c',
			configEnc: '',
			events: '["*"]',
			minSeverity: 'info',
			createdAt: '2026-12-20T00:00:00.000Z',
			updatedAt: '2026-12-20T00:00:00.000Z'
		})
		.run();
});

describe('lasting alerts', () => {
	it('are told again after the repeat time, until they end', () => {
		fire(
			'site.down',
			'a',
			{ severity: 'critical', title: 'A down' },
			{ db, now: at('2026-12-20T10:00:00.000Z') }
		);
		expect(repeatOpen({ db, now: at('2026-12-20T15:59:00.000Z') })).toBe(0);
		expect(repeatOpen({ db, now: at('2026-12-20T16:00:00.000Z') })).toBe(1);
		expect(repeatOpen({ db, now: at('2026-12-20T16:05:00.000Z') })).toBe(0);
		expect(sent()).toHaveLength(2);
		resolve('site.down', 'a', { title: 'A up' }, { db });
		expect(repeatOpen({ db, now: at('2026-12-21T16:05:00.000Z') })).toBe(0);
	});

	it('one that only needs a hand some day is told once', () => {
		evaluateReboot(true, getRules(db), { db, now: at('2026-12-20T10:00:00.000Z') });
		expect(open()).toEqual(['reboot.required:server']);
		expect(repeatOpen({ db, now: at('2026-12-21T10:00:00.000Z') })).toBe(0);
		evaluateReboot(null, getRules(db), { db });
		expect(open()).toHaveLength(1);
		evaluateReboot(false, getRules(db), { db });
		expect(open()).toEqual([]);
	});

	// regression: with the rule switched off nothing closed the ones that were open
	it('about updates end when their rule is switched off', () => {
		const waiting = { count: 2, security: 1, outside: ['caddy 2.11.10'] };
		evaluateUpdates(waiting, getRules(db), { db });
		evaluateReboot(true, getRules(db), { db });
		expect(open()).toHaveLength(3);
		const off = { ...getRules(db), notifySecurityUpdates: false };
		evaluateUpdates(waiting, off, { db });
		evaluateReboot(true, off, { db });
		expect(open()).toEqual([]);
	});
});

describe('waiting versions of Caddy and Docker', () => {
	const none = { count: 0, security: 0, outside: [] };
	it('are told beside the security updates, and each ends on its own', () => {
		evaluateUpdates({ count: 3, security: 1, outside: ['caddy 2.11.10'] }, getRules(db), { db });
		expect(open().sort()).toEqual(['security.updates:apt', 'security.updates:outside']);
		expect(sent().some((x) => JSON.stringify(x).includes('caddy 2.11.10'))).toBe(true);
		evaluateUpdates({ ...none, outside: ['caddy 2.11.10'] }, getRules(db), { db });
		expect(open()).toEqual(['security.updates:outside']);
		evaluateUpdates(none, getRules(db), { db });
		expect(open()).toEqual([]);
	});
});

describe('quiet hours', () => {
	const day = (h: number, m = 0) => new Date(2026, 11, 20, h, m);
	const night = { quietFrom: 23, quietTo: 8 };
	it('hold everything but critical messages until they end', () => {
		const info = { kind: 'deploy.finished', severity: 'info' } as const;
		expect(sendAt(info, night, day(23, 30))).toEqual(new Date(2026, 11, 21, 8));
		expect(sendAt(info, night, day(3))).toEqual(day(8));
		expect(sendAt(info, night, day(8))).toEqual(day(8));
		expect(sendAt(info, night, day(12))).toEqual(day(12));
		expect(sendAt(info, { quietFrom: 12, quietTo: 14 }, day(13))).toEqual(day(14));
		expect(sendAt({ kind: 'site.down', severity: 'critical' }, night, day(3))).toEqual(day(3));
		expect(sendAt({ kind: 'test', severity: 'info' }, night, day(3))).toEqual(day(3));
		// regression: woken by a critical alert, one heard in the morning that it had ended at once
		const end = { kind: 'site.down' as const, severity: 'info' as const };
		expect(sendAt({ ...end, closes: 'critical' }, night, day(3))).toEqual(day(3));
		expect(sendAt({ ...end, closes: 'warning' }, night, day(3))).toEqual(day(8));
		expect(sendAt(info, { quietFrom: null, quietTo: null }, day(3))).toEqual(day(3));
	});
	it('put the message in the queue for the morning', () => {
		setSetting('notify_rules', settingSchemas.notify_rules.parse(night), db);
		enqueue(
			db,
			{
				kind: 'deploy.finished',
				key: '',
				severity: 'info',
				state: 'oneshot',
				title: 't',
				body: '',
				data: {},
				at: ''
			},
			null,
			day(2)
		);
		expect(sent()[0].nextAt).toBe(day(8).toISOString());
	});
});

describe('the agent and the services', () => {
	it('an agent that never came up is told, one missed minute is not', () => {
		evaluateAgent(true, { db });
		evaluateAgent(false, { db });
		expect(open()).toEqual([]);
		evaluateAgent(false, { db });
		expect(open()).toEqual(['agent.down:agent']);
		evaluateAgent(true, { db });
		expect(open()).toEqual([]);
	});

	it('a list that could not be read closes nothing', () => {
		const svc = (active: string, sub: string) => [
			{ name: 'nginx.service', active, sub, load: 'loaded' }
		];
		evaluateServices(svc('failed', 'failed'), { db });
		evaluateServices(null, { db });
		expect(open()).toEqual(['service.failed:nginx.service']);
		// up for a moment between two failures is not back
		evaluateServices(svc('active', 'running'), { db });
		expect(open()).toEqual(['service.failed:nginx.service']);
		evaluateServices(svc('active', 'running'), { db });
		expect(open()).toEqual([]);
		// never "failed", only started again and again
		evaluateServices(svc('activating', 'auto-restart'), { db });
		expect(open()).toEqual([]);
		evaluateServices(svc('activating', 'auto-restart'), { db });
		expect(open()).toEqual(['service.failed:nginx.service']);
	});
});

describe('backups and other scheduled work', () => {
	it('tells a repository that got no good backup in time', () => {
		const now = at('2026-12-20T12:00:00.000Z');
		const repo = {
			id: 'r',
			name: 'Yerel',
			lastGoodAt: null as string | null,
			since: '2026-12-19T12:00:00.000Z'
		};
		evaluateBackups([repo], 48, { db, now });
		expect(open()).toEqual([]);
		evaluateBackups(
			[{ ...repo, since: '2026-12-01T00:00:00.000Z', lastGoodAt: '2026-12-18T11:00:00.000Z' }],
			48,
			{ db, now }
		);
		expect(open()).toEqual(['backup.missed:r']);
		evaluateBackups([{ ...repo, lastGoodAt: '2026-12-20T11:00:00.000Z' }], 48, { db, now });
		expect(open()).toEqual([]);
	});

	// regression: the plan was switched off, and "up to date again" was sent, with the id for a name
	it('does not call a backup good because nobody watches it any more', () => {
		const now = at('2026-12-20T12:00:00.000Z');
		const repo = { id: 'r', name: 'Yerel', lastGoodAt: null, since: '2026-12-01T00:00:00.000Z' };
		evaluateBackups([repo], 48, { db, now });
		evaluateBackups([], 48, { db, now });
		expect(open()).toEqual([]);
		const last = db.select().from(notificationEvent).all().at(-1)!;
		expect(last.text).toContain('backup_unwatched');
		expect(last.text).toContain('Yerel');
	});

	// regression: backups that end incomplete are no good backups; the notice says that
	// they ran, or it reads as if nothing had
	it('says so when backups ran but none of them was whole', () => {
		const now = at('2026-12-20T12:00:00.000Z');
		const repo = {
			id: 'r',
			name: 'Yerel',
			since: '2026-12-01T00:00:00.000Z',
			lastGoodAt: '2026-12-10T03:00:00.000Z'
		};
		const told = () => JSON.stringify(openEvents(db).at(-1));
		evaluateBackups([repo], 48, { db, now });
		expect(told()).not.toContain('backup_missed_partial_body');
		evaluateBackups([{ ...repo, partialAt: '2026-12-19T03:00:00.000Z' }], 48, { db, now });
		expect(told()).toContain('backup_missed_partial_body');
	});

	it('tells a task that fails three times in a row, and closes it when one works', () => {
		const ledger = dbLedger(db);
		const run = (error: string | null) => {
			ledger.started('dns.certs', new Date());
			ledger.finished('dns.certs', new Date(), error);
		};
		run('x');
		run('x');
		expect(open()).toEqual([]);
		run('x');
		expect(open()).toEqual(['schedule.failed:dns.certs']);
		run(null);
		expect(open()).toEqual([]);
	});
});

it('time the panel was off is told on the next start', () => {
	const now = at('2026-12-20T12:00:00.000Z');
	const tell = (from: string | null, serverUptimeSec = 1e6) =>
		tellDowntime(from ? new Date(from) : null, { db, now, serverUptimeSec });
	expect(tell(null)).toBe(false);
	expect(tell('2026-12-20T11:58:00.000Z')).toBe(false);
	expect(tell('2026-12-20T10:30:00.000Z')).toBe(true);
	expect(recentEvents(1, db)[0]).toMatchObject({
		kind: 'panel.down',
		title: 'Panel 90 dakika kapalı kaldı'
	});
	expect(tell('2026-12-20T10:30:00.000Z', 60)).toBe(true);
	expect(recentEvents(5, db).map((e) => e.title)).toContain('Sunucu 90 dakika kapalı kaldı');
});
