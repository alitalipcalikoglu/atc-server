import * as m from '#lib/paraglide/messages.js';
// regression: what could not be read was drawn as "nothing": a clean-up confirm that promised
// "0 images" and removed them, a database "without a container" while Docker was only slow
import { describe, expect, it } from 'vitest';
import { dbStateKey, dbStateTone } from './databases.js';
import { dbStateLabel } from './databases-labels.js';
import { pruneImpactText } from './docker-labels.js';
import { PRUNE_KINDS, pruneStamp } from '#lib/docker.js';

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
		images: { count: 3, bytes: 2048, own: 2048 },
		unusedImages: { count: 5, bytes: 4096, own: 4096 },
		allImages: { count: 7, bytes: 8192, own: 1024 },
		buildCache: { count: 1, bytes: 1024 },
		containers: { count: 2 },
		volumes: { names: ['a', 'b', 'c', 'd'], owned: 1, clusters: 0, stamp: '' },
		stamps: { images: '', unusedImages: '', buildCache: '', containers: '', all: '' }
	};
	it.each(PRUNE_KINDS)('is not worded for %s when it could not be read', (what) => {
		expect(pruneImpactText(what, null)).toBeNull();
		expect(pruneImpactText(what, impact)).toMatch(/\d/);
	});
	it('promises nothing of volumes whose content is still being read', () => {
		const reading = { ...impact, volumes: null };
		expect(pruneImpactText('volumes', reading)).toBeNull();
		expect(pruneImpactText('all', reading)).toBeNull();
		expect(pruneStamp('all', reading)).toBeNull();
		expect(pruneImpactText('images', reading)).toMatch(/\d/);
	});
	// regression: layers that images share were added up as if all of them went
	it('says what is freed for certain beside what the images add up to', () => {
		expect(pruneImpactText('all', impact)).toContain('1.0 KB – 8.0 KB');
		expect(pruneImpactText('images', impact)).toContain('2.0 KB');
	});
	it('does not call a size it could not read zero', () => {
		const unread = { ...impact, buildCache: null };
		expect(pruneImpactText('buildCache', unread)).toBe(m.docker_prune_build_cache_unknown());
		expect(pruneImpactText('all', unread)).toContain(m.docker_prune_size_unknown());
	});
	it('names what goes', () => {
		expect(pruneImpactText('volumes', impact)).toContain('4');
		expect(pruneImpactText('images', impact)).toContain('3');
		expect(pruneImpactText('all', impact)).toContain('7');
	});
});
