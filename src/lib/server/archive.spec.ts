import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const dataDir = await vi.hoisted(async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	return fs.mkdtempSync(`${os.tmpdir()}/archive-`);
});
vi.mock('#lib/server/config.js', async (orig) => {
	const real = await orig<typeof import('#lib/server/config.js')>();
	return { ...real, config: { ...real.config, DATA_DIR: dataDir } };
});
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call: vi.fn() } }));
const { sweepViews, VIEW_KEPT_MS } = await import('./archive.js');
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

// review (whole-project analysis): a copy of the panel database made to look into a backup stayed
// for as long as the backup did, and one cut short was taken for a whole one
describe('sweepViews', () => {
	it('drops copies older than a week and those cut short, and keeps the rest', () => {
		const dir = join(dataDir, 'restore-view');
		mkdirSync(dir);
		const now = Date.now();
		const file = (name: string, ageMs: number) => {
			writeFileSync(join(dir, name), 'x');
			const at = new Date(now - ageMs);
			utimesSync(join(dir, name), at, at);
		};
		file('1.db', 60_000);
		file('1.db-wal', 60_000);
		file('2.db', VIEW_KEPT_MS + 60_000);
		file('3.db.part', 60_000);
		expect(sweepViews(now)).toBe(2);
		expect(readdirSync(dir).sort()).toEqual(['1.db', '1.db-wal']);
	});
});
