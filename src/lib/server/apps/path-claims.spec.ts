import { beforeEach, describe, expect, it } from 'vitest';
import { busyPath, claimPaths, pathsOverlap, resetPathClaims } from './path-claims.js';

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
});
