import { beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../db/index.js';
import { loginAttempt, notificationChannel, notificationOutbox } from '../db/schema.js';
import { DEFAULT_RULES, openEvents } from './events.js';
import {
	evaluateCerts,
	evaluateClock,
	evaluateMissingCerts,
	LASTING_MS,
	evaluatePatches,
	forgetCertless,
	forgetClock,
	evaluateDisks,
	evaluateLogins,
	evaluateSitePasswords,
	evaluateRemoteDisks,
	evaluateAppDisks,
	evaluateServices,
	evaluateStats,
	onBackupFinished,
	onDeployFinished,
	resetWindows
} from '#lib/server/notify/rules.js';
import { appDisksTurn } from '#lib/server/panel/schedules.js';
import type { Stats } from '#lib/shared/stats.js';
import { testDb } from '#lib/server/db/db-testing.js';

const t0 = new Date('2026-12-14T10:00:00Z');
const at = (sec: number) => new Date(t0.getTime() + sec * 1000);
const stats = (cpuPct: number, memPct = 50): Stats => ({
	at: t0.toISOString(),
	cpu: { usagePct: cpuPct, cores: [cpuPct] },
	memory: {
		totalBytes: 1000,
		usedBytes: memPct * 10,
		availableBytes: 1000 - memPct * 10,
		swapTotalBytes: 0,
		swapUsedBytes: 0
	},
	loadavg: [1, 1, 1],
	net: [],
	diskIo: { readBytesPerSec: 0, writeBytesPerSec: 0 },
	uptimeSec: 1,
	processes: 1
});

describe('notification rules', () => {
	let db: ReturnType<typeof createDb>;
	beforeEach(() => {
		db = testDb();
		db.insert(notificationChannel)
			.values({
				id: 'c',
				kind: 'webhook',
				name: 'c',
				configEnc: 'x',
				createdAt: t0.toISOString(),
				updatedAt: t0.toISOString()
			})
			.run();
		resetWindows();
		forgetCertless();
		forgetClock();
	});
	const open = () =>
		openEvents(db)
			.map((e) => `${e.kind}:${e.key}:${e.severity}`)
			.sort();

	it('announces a remote disk only after two missed checks, and closes when it is back', () => {
		const disk = (state: string) => [
			{ name: 'nas', mount: '/mnt/nas', target: '//nas/x', state, error: null }
		];
		const deps = { db, now: () => t0 };
		evaluateRemoteDisks(disk('unreachable'), deps);
		expect(open()).toEqual([]);
		evaluateRemoteDisks(disk('unknown'), deps);
		evaluateRemoteDisks(disk('connecting'), deps);
		expect(open()).toEqual(['disk.disconnected:nas:critical']);
		evaluateRemoteDisks(disk('connected'), deps);
		expect(open()).toEqual([]);
	});

	// regression: with the agent away the open alerts were closed as "no limit any more"
	it('keeps an open app disk alert while the agent is away or the quota cannot be read', async () => {
		const M = 2 ** 20;
		evaluateAppDisks(
			[{ id: 'shop', name: 'Shop', usedBytes: 90 * M, limitBytes: 100 * M }],
			DEFAULT_RULES,
			{ db, now: () => t0 }
		);
		const apps = () => [{ id: 'shop', name: 'Shop', user: 'app-shop', diskLimitMb: 100 }];
		const usage = (kb: number) => () =>
			Promise.resolve({ 'app-shop': { usedKb: kb, limitKb: 100 * 1024 } });
		await appDisksTurn({ ready: () => false, apps, usage: usage(10) as never, db });
		expect(open()).toEqual(['app.disk:shop:warning']);
		await appDisksTurn({
			ready: () => true,
			apps,
			usage: () => Promise.reject(new Error('busy')),
			db
		});
		expect(open()).toEqual(['app.disk:shop:warning']);
		// read again and well below: closed for the right reason
		await appDisksTurn({ ready: () => true, apps, usage: usage(10 * 1024) as never, db });
		expect(open()).toEqual([]);
	});

	it('warns at 80 % of an app disk limit, is critical at 95 % and closes below 75 %', () => {
		const M = 2 ** 20;
		const deps = { db, now: () => t0 };
		const shop = (used: number) => ({
			id: 'shop',
			name: 'Shop',
			usedBytes: used * M,
			limitBytes: 100 * M
		});
		evaluateAppDisks([shop(79)], DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
		evaluateAppDisks([shop(81)], DEFAULT_RULES, deps);
		expect(open()).toEqual(['app.disk:shop:warning']);
		evaluateAppDisks([shop(96)], DEFAULT_RULES, deps);
		expect(open()).toEqual(['app.disk:shop:critical']);
		evaluateAppDisks([shop(77)], DEFAULT_RULES, deps); // between 75 and 80: stays open
		expect(open()).toHaveLength(1);
		evaluateAppDisks([shop(70)], DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
		evaluateAppDisks([shop(90)], DEFAULT_RULES, deps);
		// the limit taken away (or the app deleted) closes it
		evaluateAppDisks([], DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
	});

	it('takes the app disk thresholds from the rules', () => {
		const deps = { db, now: () => t0 };
		const rules = { ...DEFAULT_RULES, appDiskPercent: 60, appDiskCriticalPercent: 70 };
		const shop = (usedBytes: number) => [{ id: 'shop', name: 'Shop', usedBytes, limitBytes: 100 }];
		evaluateAppDisks(shop(61), rules, deps);
		expect(open()).toEqual(['app.disk:shop:warning']);
		evaluateAppDisks(shop(70), rules, deps);
		expect(open()).toEqual(['app.disk:shop:critical']);
		evaluateAppDisks(shop(55), rules, deps);
		expect(open()).toEqual([]);
	});

	// regression: file entries (inodes) run out with gigabytes to spare, every write then
	// fails, and nothing measured them
	it('tells a disk whose file entries run out though its bytes do not', () => {
		const disk = {
			mount: '/',
			totalBytes: 100e9,
			usedBytes: 20e9,
			availableBytes: 80e9,
			inodesTotal: 1_000_000,
			inodesFree: 20_000
		};
		evaluateDisks([disk], DEFAULT_RULES, { db });
		const [event] = openEvents(db);
		expect(`${event.kind}:${event.key}`).toBe('disk.high:/');
		expect(JSON.stringify(event)).toContain('disk_inodes_high');
		expect(JSON.stringify(event)).toContain('98');
		// entries freed: closed, with the share of the bytes
		evaluateDisks([{ ...disk, inodesFree: 900_000 }], DEFAULT_RULES, { db });
		expect(openEvents(db)).toEqual([]);
		// a file system that counts none goes by its bytes alone
		evaluateDisks([{ ...disk, inodesTotal: 0, inodesFree: 0 }], DEFAULT_RULES, { db });
		expect(openEvents(db)).toEqual([]);
	});

	it('fires and clears disk alerts with hysteresis and forgets unmounted disks', () => {
		const G = 2 ** 30;
		const deps = { db, now: () => t0 };
		evaluateDisks(
			[
				{ mount: '/', usedBytes: 92 * G, totalBytes: 100 * G, availableBytes: 8 * G },
				{ mount: '/data', usedBytes: 98 * G, totalBytes: 100 * G, availableBytes: 2 * G },
				{ mount: '/run', usedBytes: 1, totalBytes: 1000, availableBytes: 999 }
			],
			DEFAULT_RULES,
			deps
		);
		expect(open()).toEqual(['disk.high:/:warning', 'disk.high:/data:critical']);
		evaluateDisks(
			[{ mount: '/', usedBytes: 88 * G, totalBytes: 100 * G, availableBytes: 12 * G }],
			DEFAULT_RULES,
			deps
		); // 88 ≥ 85 → stays open; /data gone → resolved
		expect(open()).toEqual(['disk.high:/:warning']);
		evaluateDisks(
			[{ mount: '/', usedBytes: 80 * G, totalBytes: 100 * G, availableBytes: 20 * G }],
			DEFAULT_RULES,
			deps
		);
		expect(open()).toEqual([]);
	});

	// regression: a remote disk whose connection fell had its "disk is full" alert closed as
	// "the disk was removed", and opened again when it came back
	it('keeps the alert of a disk that is defined and cannot be measured now', () => {
		const G = 2 ** 30;
		const deps = { db, now: () => t0 };
		const root = { mount: '/', usedBytes: 10 * G, totalBytes: 100 * G, availableBytes: 90 * G };
		const offsite = {
			mount: '/mnt/offsite',
			usedBytes: 95 * G,
			totalBytes: 100 * G,
			availableBytes: 5 * G
		};
		evaluateDisks([root, offsite], DEFAULT_RULES, deps);
		expect(open()).toEqual(['disk.high:/mnt/offsite:warning']);
		// its connection is gone: no size, but the disk is still one of the panel's
		evaluateDisks([root], DEFAULT_RULES, { ...deps, unmeasured: ['/mnt/offsite'] });
		expect(open()).toEqual(['disk.high:/mnt/offsite:warning']);
		// its definition was removed
		evaluateDisks([root], DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
	});

	// regression: a name that never got its first certificate was told nowhere
	it('tells a name that is served with HTTPS and has had no certificate for an hour', () => {
		let at = t0.getTime();
		const deps = { db, now: () => new Date(at) };
		const rows = (ids: Record<string, string | null>) =>
			Object.entries(ids).map(([domain, id]) => ({ domain, id, used: true }));
		// the first look may be a site added a minute ago
		evaluateMissingCerts(rows({ 'shop.test': null, 'blog.test': 'c1' }), deps);
		// regression: looks come closer together while another alert is open, and two were enough
		at += 10 * 60_000;
		evaluateMissingCerts(rows({ 'shop.test': null, 'blog.test': 'c1' }), deps);
		expect(open()).toEqual([]);
		at += LASTING_MS;
		evaluateMissingCerts(rows({ 'shop.test': null, 'blog.test': 'c1' }), deps);
		expect(open()).toEqual(['cert.missing:shop.test:warning']);
		// certificates that could not be read say nothing: the alert stays
		evaluateMissingCerts(null, deps);
		expect(open()).toEqual(['cert.missing:shop.test:warning']);
		evaluateMissingCerts(rows({ 'shop.test': 'c2', 'blog.test': 'c1' }), deps);
		expect(open()).toEqual([]);
		// a certificate nothing uses, and a site that was removed while it waited
		evaluateMissingCerts([{ domain: 'old.test', id: null, used: false }], deps);
		at += LASTING_MS;
		evaluateMissingCerts([{ domain: 'old.test', id: null, used: false }], deps);
		expect(open()).toEqual([]);
		evaluateMissingCerts(rows({ 'gone.test': null }), deps);
		evaluateMissingCerts([], deps);
		at += LASTING_MS;
		evaluateMissingCerts(rows({ 'gone.test': null }), deps);
		expect(open()).toEqual([]);
	});

	// regression: a clock that stopped following its time server was told nowhere
	it('tells a clock that does not follow its time server for an hour', () => {
		let at = t0.getTime();
		const deps = { db, now: () => new Date(at) };
		evaluateClock({ ntp: true, ntpSynchronized: false }, deps);
		at += 60_000;
		evaluateClock({ ntp: true, ntpSynchronized: false }, deps);
		expect(open()).toEqual([]);
		at += LASTING_MS;
		evaluateClock(null, deps);
		evaluateClock({ ntp: true, ntpSynchronized: false }, deps);
		expect(open()).toEqual(['clock.unsynced:server:warning']);
		evaluateClock({ ntp: true, ntpSynchronized: true }, deps);
		expect(open()).toEqual([]);
		// switched off by the administrator: nothing is expected of it
		evaluateClock({ ntp: false, ntpSynchronized: false }, deps);
		evaluateClock({ ntp: false, ntpSynchronized: false }, deps);
		expect(open()).toEqual([]);
	});

	// regression: the daily security patches failed for weeks and nobody was told
	it('tells a failed run of the automatic patches until a later run ends well', () => {
		const deps = { db, now: () => t0 };
		const run = (result: string, day: number) => ({
			startedAt: `2026-12-${day}T06:00:00Z`,
			result
		});
		evaluatePatches({ enabled: true, runs: [run('installed', 20)] }, deps);
		expect(open()).toEqual([]);
		// the step that only fetches the packages says nothing of the installation before it
		evaluatePatches({ enabled: true, runs: [run('download', 22), run('failed', 21)] }, deps);
		expect(open()).toEqual(['patch.failed:server:warning']);
		evaluatePatches(null, deps);
		evaluatePatches({ enabled: true, runs: [] }, deps);
		expect(open()).toEqual(['patch.failed:server:warning']);
		evaluatePatches({ enabled: true, runs: [run('nothing', 23), run('failed', 21)] }, deps);
		expect(open()).toEqual([]);
		evaluatePatches({ enabled: true, runs: [run('failed', 24)] }, deps);
		evaluatePatches({ enabled: false, runs: [run('failed', 24)] }, deps);
		expect(open()).toEqual([]);
	});

	it('needs the condition to hold for the sustain window', () => {
		const rules = { ...DEFAULT_RULES, sustainMinutes: 1 };
		for (let s = 0; s < 50; s += 5) evaluateStats(stats(99), rules, { db, now: () => at(s) });
		expect(open()).toEqual([]); // 50 s < 80% of 60 s
		evaluateStats(stats(99), rules, { db, now: () => at(55) });
		expect(open()).toEqual(['cpu.high:cpu:warning']);
		evaluateStats(stats(20), rules, { db, now: () => at(60) });
		expect(open()).toEqual([]);
	});

	// regression: 5 % are kept for root: a disk no app could write to was "95 % full, a warning",
	// and with the threshold at 96 or more it was not told at all
	it('calls a disk without room for programs full', () => {
		const G = 2 ** 30;
		const full = { mount: '/', usedBytes: 38 * G, totalBytes: 40 * G, availableBytes: 0 };
		evaluateDisks([full], { ...DEFAULT_RULES, diskPercent: 99 }, { db, now: () => t0 });
		expect(open()).toEqual(['disk.high:/:critical']);
		expect(openEvents(db)[0].title).toContain('100');
	});

	// regression: readings of a clock that was ahead kept the alert back until it had caught up
	it('measures anew after the clock was set back', () => {
		const rules = { ...DEFAULT_RULES, sustainMinutes: 1 };
		for (let s = 10_000; s < 10_030; s += 5)
			evaluateStats(stats(99), rules, { db, now: () => at(s) });
		for (let s = 0; s <= 55; s += 5) evaluateStats(stats(99), rules, { db, now: () => at(s) });
		expect(open()).toEqual(['cpu.high:cpu:warning']);
	});

	it('tracks failed services, late certificates and login bursts', () => {
		const deps = { db, now: () => t0 };
		evaluateServices(
			[
				{ name: 'nginx', active: 'failed', sub: 'failed', load: 'loaded' },
				{ name: 'ssh', active: 'active', sub: 'running', load: 'loaded' }
			],
			deps
		);
		expect(open()).toEqual(['service.failed:nginx:critical']);
		const well = [{ name: 'nginx', active: 'active', sub: 'running', load: 'loaded' }];
		// regression: a look that met a service between two ends said it was back
		evaluateServices(well, deps);
		expect(open()).toEqual(['service.failed:nginx:critical']);
		evaluateServices(well, deps);
		expect(open()).toEqual([]);
		// a task has its own alert, a session is no service
		evaluateServices(
			['atc-task-x.service', 'run-p17-i18.service', 'user@501.service'].map((name) => ({
				name,
				active: 'failed',
				sub: 'failed',
				load: 'loaded'
			})),
			deps
		);
		expect(open()).toEqual([]);
		evaluateCerts(
			[
				{ domain: 'a.test', notAfter: at(3 * 86_400).toISOString() },
				{ domain: 'b.test', notAfter: at(40 * 86_400).toISOString() },
				{ domain: 'c.test', notAfter: at(-1).toISOString() }
			],
			DEFAULT_RULES,
			deps
		);
		expect(open()).toEqual(['cert.late:a.test:warning', 'cert.late:c.test:critical']);
		for (let i = 0; i < 12; i++)
			db.insert(loginAttempt)
				.values({
					at: at(-60 * i).toISOString(),
					ip: i % 2 ? '203.0.113.5' : '198.51.100.7',
					username: 'admin',
					ok: false
				})
				.run();
		evaluateLogins(db, DEFAULT_RULES, t0);
		expect(open()).toContain('login.failed:panel:warning');
		const ev = openEvents(db).find((e) => e.kind === 'login.failed')!;
		expect(ev.body).toContain('203.0.113.5: 6');
	});

	// regression: nobody heard of guesses at the password of a site
	it('tells of wrong passwords at a site, and of the quiet after them', () => {
		const deps = { db, now: () => t0 };
		const tries = (count: number) => [
			{
				site: 'shop',
				count,
				top: [
					['203.0.113.5', count - 1],
					['198.51.100.7', 1]
				] as [string, number][]
			}
		];
		// a few typos are nothing to tell
		evaluateSitePasswords(tries(3), DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
		evaluateSitePasswords(tries(DEFAULT_RULES.failedLogins), DEFAULT_RULES, deps);
		expect(open()).toEqual(['site.password:shop:warning']);
		const ev = openEvents(db).find((e) => e.kind === 'site.password')!;
		expect(ev.title).toBe('shop sitesinin parolası son 15 dakikada 10 kez yanlış girildi');
		expect(ev.body).toBe('203.0.113.5: 9, 198.51.100.7: 1');
		// fewer, but not none: still open; the sign-ins of the panel are another matter
		evaluateSitePasswords(tries(2), DEFAULT_RULES, deps);
		expect(open()).toEqual(['site.password:shop:warning']);
		evaluateSitePasswords([], DEFAULT_RULES, deps);
		expect(open()).toEqual([]);
		const sent = db.select().from(notificationOutbox).all();
		expect(sent.map((o) => (JSON.parse(o.payload) as { state: string }).state)).toEqual([
			'firing',
			'resolved'
		]);
	});

	it('announces deploy and backup results as one-shots', () => {
		const deps = { db, now: () => t0 };
		onDeployFinished(
			'app',
			'shop',
			{
				id: 1,
				status: 'rolled_back',
				releaseDir: null,
				commit: 'abcdef1234',
				error: 'health check failed'
			},
			deps
		);
		onDeployFinished(
			'site',
			'blog',
			{ id: 2, status: 'ok', releaseDir: '/x', commit: 'abcdef1234', error: null },
			deps
		);
		// a part is told through the whole backup, with the outcome of all its parts
		onBackupFinished(
			{ kind: 'files', status: 'failed', error: 'repo locked', bytes: 0, snapshotId: null },
			deps
		);
		onBackupFinished(
			{ kind: 'backup', status: 'failed', error: 'files', bytes: 0, snapshotId: null },
			deps
		);
		onBackupFinished(
			{ kind: 'backup', status: 'partial', error: 'db shop', bytes: 0, snapshotId: null },
			deps
		);
		onBackupFinished(
			{ kind: 'forget', status: 'ok', error: null, bytes: 0, snapshotId: null },
			deps
		);
		// nothing is wrong with the repository, but not everything was tried
		onBackupFinished(
			{ kind: 'check', status: 'partial', error: 'too large', bytes: 0, snapshotId: null },
			deps
		);
		const payloads = db
			.select()
			.from(notificationOutbox)
			.all()
			.map((o) => JSON.parse(o.payload) as { title: string; severity: string });
		expect(payloads.map((p) => [p.title, p.severity])).toEqual([
			['shop dağıtımı başarısız oldu ve geri alındı', 'critical'],
			['blog dağıtıldı (abcdef1)', 'info'],
			['Yedek başarısız oldu', 'critical'],
			['Yedek eksik: bazı parçalar alınamadı', 'warning'],
			[expect.stringContaining('tamamı denenemedi'), 'info']
		]);
	});
});
