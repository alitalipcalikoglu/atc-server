// regression: what could not be read was drawn as "nothing": a clean-up confirm that promised
// "0 images" and removed them, a database "without a container" while Docker was only slow
import { describe, expect, it } from 'vitest';
import { dbStateKey, dbStateTone } from './databases.js';
import { dbStateLabel } from './databases-labels.js';
import { pruneImpactText } from './docker-labels.js';
import { PRUNE_KINDS } from '#lib/docker.js';

describe('the state of a database container', () => {
	it('is unknown, not missing, when Docker did not answer', () => {
		expect(dbStateKey(undefined)).toBe('unknown');
		expect(dbStateKey(null)).toBe('missing');
		expect(dbStateKey('running')).toBe('running');
		expect(dbStateTone(undefined)).toBe('warn');
		expect(dbStateLabel(undefined)).toBe('Durum okunamadı');
		expect(dbStateLabel(null)).toBe('Kapsayıcı yok');
	});
});

describe('the effect of a Docker clean-up', () => {
	const impact = {
		images: { count: 3, bytes: 2048 },
		unusedImages: { count: 5, bytes: 4096 },
		allImages: { count: 7, bytes: 8192 },
		buildCache: { count: 1, bytes: 1024 },
		containers: { count: 2 },
		volumes: { names: ['a', 'b', 'c', 'd'], owned: 1, clusters: 0 }
	};
	it.each(PRUNE_KINDS)('is not worded for %s when it could not be read', (what) => {
		expect(pruneImpactText(what, null)).toBeNull();
		expect(pruneImpactText(what, impact)).toMatch(/\d/);
	});
	it('names what goes', () => {
		expect(pruneImpactText('volumes', impact)).toContain('4');
		expect(pruneImpactText('images', impact)).toContain('3');
		expect(pruneImpactText('all', impact)).toContain('7');
	});
});
