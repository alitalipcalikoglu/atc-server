import { describe, expect, it } from 'vitest';
import { audit } from './audit.js';
import { auditActors, auditCsvPages, csvField, listAudit, parseAuditFilter } from './audit-view.js';
import { setDateTimePrefs } from '#lib/datetime-prefs.svelte.js';
import { DEFAULT_DATETIME_PREFS } from '#lib/datetime.js';
import { auditArea } from '#lib/audit.js';
import { auditLog } from '#lib/server/db/schema.js';
import { testDb } from '#lib/server/db/db-testing.js';

function seeded() {
	const db = testDb();
	audit('admin', 'apps.deploy.git', 'blog', { job: 'j1' }, '10.0.0.1', db);
	audit('admin', 'site.delete', 'shop', undefined, '10.0.0.2', db);
	audit('ayse', 'security.firewall.add', 'rule 22/tcp', undefined, '10.0.0.3', db);
	audit('auto-deploy', 'deploy.auto.started', 'site:blog', undefined, '140.82.1.1', db);
	audit('admin', 'weird_100%', null as unknown as undefined, undefined, undefined, db);
	// dates for the day filter
	db.update(auditLog).set({ at: '2026-12-01T10:00:00.000Z' }).run();
	audit('admin', 'settings.name', undefined, undefined, '10.0.0.1', db);
	return db;
}
const filter = (q: string) => parseAuditFilter(new URLSearchParams(q));

describe('audit log', () => {
	it('groups actions by their first segment', () => {
		expect(auditArea('apps.deploy.git')).toBe('apps');
		expect(auditArea('site.delete')).toBe('sites');
		expect(auditArea('deploy.auto.started')).toBe('apps');
		expect(auditArea('remotedisk.add')).toBe('server');
		expect(auditArea('mystery')).toBe('other');
		// regression: features added later (VPN, tasks, store, terminal, API, updates) fell under "Other"
		for (const [action, area] of [
			['vpn.device.add', 'server'],
			['tasks.start', 'server'],
			['task.failed', 'server'],
			['store.install', 'store'],
			['terminal.close', 'terminal'],
			['api.key.create', 'settings'],
			['update.start', 'settings'],
			['app.persist', 'apps']
		])
			expect(auditArea(action)).toBe(area);
	});

	it('marks failed attempts and filters by result', () => {
		const db = seeded();
		audit('admin', 'apps.restart.failed', 'blog', undefined, '10.0.0.1', db);
		audit('eve', 'auth.login.fail', undefined, undefined, '10.0.0.9', db);
		const failed = listAudit(filter('result=failed'), db).rows;
		expect(failed.map((r) => r.action).sort()).toEqual(['apps.restart.failed', 'auth.login.fail']);
		expect(failed.every((r) => r.failed)).toBe(true);
		const ok = listAudit(filter('result=ok'), db);
		expect(ok.total).toBe(6);
		expect(ok.rows.some((r) => r.failed)).toBe(false);
		expect(listAudit(filter('result=bogus'), db).total).toBe(8);
	});

	it('filters by section, person, text and day, newest first', () => {
		const db = seeded();
		expect(listAudit(filter(''), db).total).toBe(6);
		expect(listAudit(filter(''), db).rows[0].action).toBe('settings.name');
		expect(listAudit(filter('area=sites'), db).rows.map((r) => r.action)).toEqual(['site.delete']);
		expect(listAudit(filter('area=apps'), db).total).toBe(2);
		expect(listAudit(filter('area=other'), db).rows.map((r) => r.action)).toEqual(['weird_100%']);
		expect(listAudit(filter('actor=ayse'), db).total).toBe(1);
		expect(listAudit(filter('q=10.0.0.2'), db).rows[0].target).toBe('shop');
		// % and _ are plain text, not patterns
		expect(listAudit(filter('q=100%25'), db).total).toBe(1);
		expect(listAudit(filter('q=_'), db).total).toBe(1);
		expect(listAudit(filter('to=2026-12-01'), db).total).toBe(5);
		expect(listAudit(filter('from=2026-12-02'), db).total).toBe(1);
		expect(auditActors(db)).toEqual(['admin', 'auto-deploy', 'ayse']);
	});

	// regression: the days of the filter were days of UTC, the times in the list those of the panel
	it('takes a day as the clock of the list has it', () => {
		const db = testDb();
		// 28 December, 01:30 in Istanbul
		db.insert(auditLog).values({ at: '2026-12-27T22:30:00.000Z', actor: 'a', action: 'x.y' }).run();
		setDateTimePrefs({ ...DEFAULT_DATETIME_PREFS, zone: 'Europe/Istanbul' });
		try {
			expect(listAudit(filter('from=2026-12-28&to=2026-12-28'), db).total).toBe(1);
			expect(listAudit(filter('to=2026-12-27'), db).total).toBe(0);
		} finally {
			setDateTimePrefs(DEFAULT_DATETIME_PREFS);
		}
	});

	it('ignores malformed filters and clamps the page', () => {
		const db = seeded();
		const f = filter('area=nope&from=yesterday&page=-3');
		expect(f).toMatchObject({ area: undefined, from: undefined, page: 1 });
		expect(listAudit(filter('page=99'), db)).toMatchObject({ page: 1, pages: 1 });
	});

	it('exports CSV that a spreadsheet cannot run', () => {
		expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
		expect(csvField('-1')).toBe("'-1");
		expect(csvField('a,b')).toBe('"a,b"');
		expect(csvField(null)).toBe('');
		const csv = [...auditCsvPages(filter('actor=ayse'), seeded())].join('');
		expect(csv.split('\r\n')[0]).toBe('time,actor,action,target,ip,detail');
		expect(csv).toContain('ayse,security.firewall.add,rule 22/tcp,10.0.0.3,');
		expect(csv.trim().split('\r\n')).toHaveLength(2);
	});

	// review (whole-project analysis): the export read and joined the whole log in one go
	it('exports page by page without losing or repeating a row, same instant included', async () => {
		const { auditCsvStream } = await import('./audit-view.js');
		const db = seeded();
		const { auditLog } = await import('#lib/server/db/schema.js');
		db.delete(auditLog).run();
		for (let i = 0; i < 25; i++)
			db.insert(auditLog)
				.values({
					// several rows share an instant: the next page starts by the id then
					at: `2026-12-01T10:00:0${Math.floor(i / 9)}.000Z`,
					actor: 'admin',
					action: 'apps.restart',
					target: `app-${String(i).padStart(2, '0')}`
				})
				.run();
		const pages = [...auditCsvPages(filter(''), db, 10)];
		expect(pages).toHaveLength(4);
		const targets = pages
			.slice(1)
			.join('')
			.trim()
			.split('\r\n')
			.map((l) => l.split(',')[3]);
		expect(new Set(targets).size).toBe(25);
		expect(targets[0]).toBe('app-24');
		let text = '';
		const reader = auditCsvStream(filter(''), db).getReader();
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			text += new TextDecoder().decode(value);
		}
		expect(text.trim().split('\r\n')).toHaveLength(26);
	});
});
