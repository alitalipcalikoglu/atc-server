import { describe, expect, it } from 'vitest';
import { MANIFEST_MAX, manifestText, partsInManifest } from './backup-manifest.js';

const id = (c: string) => c.repeat(64);

describe('the list of a backup', () => {
	it('names the parts of its own file snapshot only', () => {
		const all = [{ id: id('a') }, { id: id('b') }, { id: id('c') }];
		const text = manifestText(id('a'), [id('b')]);
		expect([...partsInManifest(text, id('a'), all)!]).toEqual([id('b')]);
		expect(partsInManifest(text, id('d'), all)).toBeNull();
		expect(partsInManifest('not json', id('a'), all)).toBeNull();
		expect(partsInManifest('{"atc":"backup","v":2}', id('a'), all)).toBeNull();
	});

	it('fits in one argument for a hundred parts', () => {
		const parts = Array.from({ length: 100 }, (_, i) => i.toString(16).padStart(64, '0'));
		expect(manifestText(id('a'), parts).length).toBeLessThanOrEqual(MANIFEST_MAX);
	});
});
