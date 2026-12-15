import { describe, expect, it } from 'vitest';
import { jobLabel, sortJobs } from './jobs.js';

describe('job tray helpers', () => {
	it('labels known kinds, keeps the image name and falls back to the raw kind', () => {
		expect(jobLabel('apt.upgrade')).toBe('Paket güncellemesi');
		expect(jobLabel('docker.pull:nginx:1.27')).toBe('İmaj indirme: nginx:1.27');
		expect(jobLabel('deploy:site:abc')).toBe('Site dağıtımı');
		expect(jobLabel('deploy:app:abc')).toBe('Uygulama dağıtımı');
		expect(jobLabel('db.dump:x1')).toBe('Veritabanı dökümü');
		expect(jobLabel('something.new')).toBe('something.new');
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
