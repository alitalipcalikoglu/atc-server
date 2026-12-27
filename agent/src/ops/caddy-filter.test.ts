// The panel's own build of Caddy put in place and taken back: what is on the disk at each end.
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CADDY_FILTER, filterAsset } from '../../../src/lib/shared/caddy-filter.ts';

const dir = mkdtempSync(join(tmpdir(), 'caddy-filter-'));
vi.stubEnv('CADDY_FILTER_DIR', join(dir, 'filter'));
vi.stubEnv('CADDY_FILTER_DROPIN', join(dir, 'zz.conf'));
vi.stubEnv('CADDY_LOG_DIR', join(dir, 'log'));
// the test's own account owns what it writes
vi.mock('../os/system-file.ts', () => ({
	writeDurable: (path: string, text: string) => writeFile(path, text)
}));
const { installFilter, removeFilter } = await import('./caddy-filter.ts');
const { caddyBin, filterInUse } = await import('../caddy-bin.ts');
afterAll(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

const ctx = { emit: () => undefined, signal: new AbortController().signal };
const own = join(dir, 'filter', CADDY_FILTER.version, 'caddy');
/** `starts`: whether Caddy answers with the drop-in that is there. */
function server(starts: (dropin: string) => boolean = () => true) {
	const restarts: string[] = [];
	let now = '';
	return {
		restarts,
		deps: {
			arch: () => Promise.resolve('arm64'),
			download: (name: string, to: string, sum: string) =>
				writeFile(
					to,
					name === filterAsset('arm64') && sum === CADDY_FILTER.sha256.arm64 ? 'caddy' : 'x'
				),
			check: () => Promise.resolve(),
			restart: async () => {
				now = await readFile(join(dir, 'zz.conf'), 'utf8').catch(() => '');
				restarts.push(now ? 'own' : 'packaged');
				if (!starts(now)) throw new Error('caddy.service failed');
			},
			up: () => Promise.resolve(true)
		}
	};
}

beforeEach(async () => {
	rmSync(join(dir, 'filter'), { recursive: true, force: true });
	rmSync(join(dir, 'zz.conf'), { force: true });
	await mkdir(join(dir, 'filter', '2.0.0-1'), { recursive: true });
	await mkdir(join(dir, 'log'), { recursive: true });
});

describe('the own build of Caddy', () => {
	it('runs from the next start on, and older builds go', async () => {
		const s = server();
		expect(await caddyBin()).toBe('caddy');
		expect(await installFilter(ctx, s.deps)).toBe(CADDY_FILTER.version);
		expect(s.restarts).toEqual(['own']);
		expect(await filterInUse()).toEqual({ bin: own, version: CADDY_FILTER.version });
		expect(await readFile(own, 'utf8')).toBe('caddy');
		expect(await readdir(join(dir, 'filter'))).toEqual([CADDY_FILTER.version]);
		const dropin = await readFile(join(dir, 'zz.conf'), 'utf8');
		// the command of the package's unit is emptied first, or systemd refuses two of them
		expect(dropin).toMatch(/ExecStart=\nExecStart=\//);
	});

	it('is taken back when Caddy does not start with it', async () => {
		const s = server((dropin) => dropin === '');
		await expect(installFilter(ctx, s.deps)).rejects.toThrow('caddy.service failed');
		expect(s.restarts).toEqual(['own', 'packaged']);
		expect(await filterInUse()).toBeNull();
	});

	it('is not put in place when it fails its check', async () => {
		const s = server();
		const deps = { ...s.deps, check: () => Promise.reject(new Error('no such module')) };
		await expect(installFilter(ctx, deps)).rejects.toThrow('no such module');
		expect(s.restarts).toEqual([]);
		expect(await readdir(join(dir, 'filter', CADDY_FILTER.version))).toEqual([]);
	});

	it('leaves with its files and what its firewall wrote down', async () => {
		const s = server();
		await installFilter(ctx, s.deps);
		for (const n of ['waf.log', 'waf-2026-12-01T00-00-00.000-size.log', 'site-shop.log'])
			await writeFile(join(dir, 'log', n), 'x');
		await removeFilter(s.deps);
		expect(s.restarts).toEqual(['own', 'packaged']);
		expect(await caddyBin()).toBe('caddy');
		expect(await readdir(join(dir, 'log'))).toEqual(['site-shop.log']);
		expect(await readdir(dir)).not.toContain('filter');
	});
});
