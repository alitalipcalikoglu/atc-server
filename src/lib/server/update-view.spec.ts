import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
const run = vi.hoisted(() => ({ status: 'unknown' }));
vi.mock('./updates.js', async () => ({
	...(await vi.importActual<object>('./updates.js')),
	lastUpdate: () => ({ id: 'u1', version: '1.2.0', startedAt: '2026-12-20T00:00:00Z' }),
	updateStatus: () =>
		run.status === 'down'
			? Promise.reject(new Error('agent down'))
			: Promise.resolve({ id: 'u1', status: run.status, phase: '', error: null, log: [] })
}));
import { loadLastRun, releaseNotes } from './update-view.js';

describe('loadLastRun', () => {
	it('tells nothing about a run the agent forgot when the server restarted', async () => {
		// regression: the updates window kept "its state could not be read" after every reboot
		run.status = 'unknown';
		expect(await loadLastRun()).toBeNull();
		run.status = 'failed';
		expect((await loadLastRun())?.status).toBe('failed');
		run.status = 'down';
		expect((await loadLastRun())?.status).toBe('unknown');
	});
});

describe('releaseNotes', () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	it("reads the version's section from the release's own CHANGELOG.md", async () => {
		const dir = mkdtempSync(join(tmpdir(), 'atc-release-'));
		dirs.push(dir);
		writeFileSync(join(dir, 'CHANGELOG.md'), '## [1.2.0] - x\n- two\n\n## [1.1.0] - y\n- one\n');
		expect(await releaseNotes(dir, '1.2.0')).toBe('- two');
		expect(await releaseNotes(dir, '1.0.0')).toBe('');
	});

	it('is empty when the release has no CHANGELOG.md', async () => {
		expect(await releaseNotes(join(tmpdir(), 'atc-no-such-release'), '1.2.0')).toBe('');
	});
});
