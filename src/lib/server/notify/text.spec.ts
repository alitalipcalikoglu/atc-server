import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, runMigrations, type Db } from '../db/index.js';
import { notificationChannel, notificationOutbox } from '../db/schema.js';
import { setSetting } from '../settings.js';
import { overwriteGetLocale } from '#lib/paraglide/runtime.js';
import { DEFAULT_RULES, fire, resolve } from './events.js';
import { eventText, renderText, say } from './text.js';

vi.mock('#lib/server/log.js', () => ({
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}));

let db: Db;
beforeEach(() => {
	db = createDb(':memory:');
	runMigrations(db);
	overwriteGetLocale(() => 'tr');
});

describe('event texts', () => {
	it('says the same thing in both languages, texts inside texts too', () => {
		const t = say('run_failed', { run: say('run_backup_of', { name: 'blog' }) });
		expect(renderText(t, 'tr')).toBe('Yedek: blog başarısız oldu');
		expect(renderText(t, 'en')).toBe('Backup of blog failed');
		expect(renderText('exit 1', 'tr')).toBe('exit 1');
	});

	// regression (user report): the history showed English events in the Turkish panel
	it('shows a stored event in the language of the reader', () => {
		const { event } = fire(
			'disk.high',
			'/',
			{ severity: 'warning', title: say('disk_high', { mount: '/', percent: 91 }) },
			{ db }
		);
		expect(eventText(event).title).toBe('Disk / %91 dolu');
		overwriteGetLocale(() => 'en');
		expect(eventText(event).title).toBe('Disk / is 91% full');
	});

	it('keeps showing events stored before this, and one it cannot read, as they were sent', () => {
		expect(eventText({ title: 'Old', body: 'b', text: null })).toEqual({ title: 'Old', body: 'b' });
		const text = JSON.stringify({ title: { id: 'of_a_newer_version', params: {} }, body: '' });
		expect(eventText({ title: 'Sent', body: '', text })).toEqual({ title: 'Sent', body: '' });
	});

	it('sends the channels the language of the rules', () => {
		db.insert(notificationChannel)
			.values({
				id: 'c1',
				kind: 'ntfy',
				name: 'phone',
				enabled: true,
				configEnc: '',
				events: '["*"]',
				minSeverity: 'info',
				createdAt: '',
				updatedAt: ''
			})
			.run();
		setSetting('notify_rules', { ...DEFAULT_RULES, language: 'en' }, db);
		fire('agent.down', 'agent', { severity: 'critical', title: say('agent_down') }, { db });
		setSetting('notify_rules', { ...DEFAULT_RULES, language: 'tr' }, db);
		resolve('agent.down', 'agent', { title: say('agent_back') }, { db });
		const sent = db.select().from(notificationOutbox).all();
		expect(sent.map((r) => (JSON.parse(r.payload) as { title: string }).title)).toEqual([
			'The root agent is not responding',
			'Root ajanı yeniden çalışıyor'
		]);
	});

	it('has no sentence written into a producer', () => {
		const files = [
			'notify/rules',
			'apps/app-usage',
			'host/tasks',
			'host/task-runs',
			'uptime/probe',
			'panel/updates',
			'store/sources',
			'store/store',
			'store/update',
			'store/image-check',
			'platform/schedule-ledger',
			'db/care',
			'dns/wildcard'
		];
		for (const f of files) {
			const src = readFileSync(new URL(`../${f}.ts`, import.meta.url), 'utf8');
			for (const call of src.split(/\b(?:fire|notify|resolve|resolveMissing)\(/).slice(1))
				expect(call.slice(0, 400), f).not.toMatch(/\btitle:\s*['`]/);
		}
	});
});
