import { describe, expect, it } from 'vitest';
import { endedJobs, jobLabel, jobState, sortJobs } from './jobs.js';
import * as m from '#lib/paraglide/messages.js';

describe('job tray helpers', () => {
	it('shows a job that ended before its services were ready as such', () => {
		const ok = { status: 'ok' as const, error: null };
		expect(jobState({ ...ok, notReady: ['db'] })).toEqual({
			tone: 'warn',
			text: m.job_not_ready()
		});
		expect(jobState({ ...ok, notReady: [] }).tone).toBe('ok');
	});

	// regression: a restore that left something out ended like one that brought everything back
	it('shows a job that left something out as such', () => {
		const ok = { status: 'ok' as const, error: null, notReady: [] };
		expect(jobState({ ...ok, warnings: ['the alias info@'] })).toEqual({
			tone: 'warn',
			text: m.job_incomplete()
		});
		expect(jobState({ ...ok, warnings: [] }).tone).toBe('ok');
		expect(jobState({ ...ok, status: 'failed', warnings: ['x'] }).tone).not.toBe('warn');
	});

	it('labels known kinds, keeps the image name and falls back to the raw kind', () => {
		expect(jobLabel('apt.upgrade')).toBe('Paket güncellemesi');
		expect(jobLabel('docker.pull:nginx:1.27')).toBe('İmaj indirme: nginx:1.27');
		expect(jobLabel('site.delete:blog')).toBe('Site silme: blog');
		expect(jobLabel('vpn.apply')).toBe('VPN uygulama');
		expect(jobLabel('deploy:site:abc')).toBe('Site dağıtımı');
		expect(jobLabel('deploy:app:abc')).toBe('Uygulama dağıtımı');
		expect(jobLabel('db.dump:x1')).toBe('Veritabanı yedeği');
		expect(jobLabel('something.new')).toBe('something.new');
		// regression: these were shown as they are
		expect(jobLabel('mail.server')).toBe('Posta sunucusu');
		expect(jobLabel('store.update:blog')).toBe('blog güncellemesi');
		expect(jobLabel('panel.update.wait')).toBe('Güncelleme sırasını bekliyor');
	});
	it('notices every job that ended between two lists', () => {
		const a = { id: 'a', status: 'running' as const };
		const done = { id: 'a', status: 'ok' as const };
		expect(endedJobs([a], [a])).toEqual([]);
		expect(endedJobs([a], [done])).toEqual(['a']);
		expect(endedJobs([done], [done])).toEqual([]);
		// started and ended between the two, or forgotten by a restarted panel
		expect(endedJobs([], [done])).toEqual(['a']);
		expect(endedJobs([a], [])).toEqual(['a']);
		expect(endedJobs([], [a])).toEqual([]);
	});
	it('puts running jobs first, then the newest finished', () => {
		const jobs = sortJobs([
			{ status: 'ok' as const, startedAt: '2026-01-01T10:00:00Z', id: 'a' },
			{ status: 'running' as const, startedAt: '2026-01-01T09:00:00Z', id: 'b' },
			{ status: 'failed' as const, startedAt: '2026-01-01T11:00:00Z', id: 'c' }
		]);
		expect(jobs.map((j) => j.id)).toEqual(['b', 'c', 'a']);
	});
});
