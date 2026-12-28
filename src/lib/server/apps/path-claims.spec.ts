import { beforeEach, describe, expect, it } from 'vitest';
import { busyPath, claimPaths, pathsOverlap, resetPathClaims, withPaths } from './path-claims.js';

// a delete of a folder could start while a copy of the same folder was still running
describe('path claims', () => {
	beforeEach(() => resetPathClaims());

	it('tells paths that overlap from neighbours with a common prefix', () => {
		expect(pathsOverlap('/srv/a', '/srv/a/')).toBe(true);
		expect(pathsOverlap('/srv/a', '/srv/a/b/c')).toBe(true);
		expect(pathsOverlap('/srv/a/b', '/srv/a')).toBe(true);
		expect(pathsOverlap('/srv/a', '/srv/ab')).toBe(false);
		expect(pathsOverlap('/', '/etc')).toBe(true);
	});

	it('refuses paths a running operation holds until it lets them go', () => {
		const release = claimPaths(['/srv/site', '/backup/site']);
		expect(busyPath(['/srv/site/index.html'])).toBe('/srv/site');
		expect(busyPath(['/srv/other'])).toBeUndefined();
		release();
		release();
		expect(busyPath(['/srv/site'])).toBeUndefined();
	});

	// regression: a file saved or uploaded into a folder a restore was replacing was gone after it
	it('lets nothing into a folder that is held still, and a quick change beside a job', () => {
		const job = claimPaths(['/srv/site']);
		expect(busyPath(['/srv/site/a.txt'], 'touch')).toBeUndefined();
		job();
		const upload = claimPaths(['/srv/site/big.zip'], 'touch');
		expect(busyPath(['/srv/site'], 'still')).toBe('/srv/site/big.zip');
		expect(busyPath(['/srv/site/big.zip'], 'touch')).toBeUndefined();
		upload();
		const still = claimPaths(['/srv/site'], 'still');
		for (const kind of ['job', 'touch', 'still'] as const)
			expect(busyPath(['/srv/site/a.txt'], kind)).toBe('/srv/site');
		expect(busyPath(['/srv/other'], 'touch')).toBeUndefined();
		still();
	});

	it('lets the paths go however the work ends', async () => {
		const real = (paths: readonly string[]) => Promise.resolve(paths);
		const how = {
			paths: ['/srv/a'],
			real,
			kind: 'still' as const,
			refuse: (p: string) => new Error(p)
		};
		await expect(
			withPaths(how, () => withPaths({ ...how, kind: 'touch' }, () => Promise.resolve(1)))
		).rejects.toThrow('/srv/a');
		expect(await withPaths(how, () => Promise.resolve(2))).toBe(2);
	});
});
