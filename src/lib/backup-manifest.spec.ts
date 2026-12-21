import { describe, expect, it } from 'vitest';
import {
	MANIFEST_PARTS_MAX,
	MANIFEST_TAG,
	manifestFile,
	manifestFor,
	manifestText,
	partsInManifest
} from './backup-manifest.js';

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

	// review: the list was one argument of 2000 characters; 103 parts were not written at all
	it('names a thousand parts and reads them back', () => {
		const parts = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(64, '0'));
		const all = parts.map((p) => ({ id: p }));
		expect(partsInManifest(manifestText(id('a'), parts), id('a'), all)?.size).toBe(1000);
	});

	// review: a list longer than a restore reads back was written all the same
	it('writes no list a restore could not read', () => {
		const parts = (n: number) =>
			Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, '0'));
		expect(() => manifestText(id('a'), parts(MANIFEST_PARTS_MAX))).not.toThrow();
		expect(() => manifestText(id('a'), parts(MANIFEST_PARTS_MAX + 1))).toThrow();
	});

	// review: a restore read the first three lists after the file snapshot and missed the right one
	it('finds the list of a file snapshot by its file name, among any number', () => {
		const list = (files: string) => ({
			paths: [`/${manifestFile(id(files))}`],
			tags: [MANIFEST_TAG]
		});
		const all = ['b', 'c', 'd', 'e', 'a'].map(list);
		expect(manifestFor(all, id('a'))).toBe(all[4]);
		expect(manifestFor(all, id('f'))).toBeUndefined();
	});
});
