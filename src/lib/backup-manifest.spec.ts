import { describe, expect, it } from 'vitest';
import { MANIFEST_TAG } from './backups.js';
import {
	MANIFEST_PARTS_MAX,
	manifestFile,
	manifestFor,
	manifestParts,
	manifestText
} from './backup-manifest.js';

const id = (c: string) => c.repeat(64);
const partsInManifest = (...asked: Parameters<typeof manifestParts>) =>
	manifestParts(...asked)?.found ?? null;

describe('the list of a backup', () => {
	it('names the parts of its own file snapshot only', () => {
		const all = [{ id: id('a') }, { id: id('b') }, { id: id('c') }];
		const text = manifestText(id('a'), [id('b')]);
		expect([...partsInManifest(text, id('a'), all)!]).toEqual([id('b')]);
		expect(partsInManifest(text, id('d'), all)).toBeNull();
		expect(partsInManifest('not json', id('a'), all)).toBeNull();
		expect(partsInManifest('{"atc":"backup","v":2}', id('a'), all)).toBeNull();
	});

	// regression: the list was one argument of 2000 characters; 103 parts were not written at all
	it('names a thousand parts and reads them back', () => {
		const parts = Array.from({ length: 1000 }, (_, i) => i.toString(16).padStart(64, '0'));
		const all = parts.map((p) => ({ id: p }));
		expect(partsInManifest(manifestText(id('a'), parts), id('a'), all)?.size).toBe(1000);
	});

	// regression: a list longer than a restore reads back was written all the same
	it('writes no list a restore could not read', () => {
		const parts = (n: number) =>
			Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, '0'));
		expect(() => manifestText(id('a'), parts(MANIFEST_PARTS_MAX))).not.toThrow();
		expect(() => manifestText(id('a'), parts(MANIFEST_PARTS_MAX + 1))).toThrow();
	});

	// regression: a restore read the first three lists after the file snapshot and missed the right one
	it('finds the list of a file snapshot by its file name, among any number', () => {
		const list = (files: string) => ({
			id: files,
			paths: [`/${manifestFile(id(files))}`],
			tags: [MANIFEST_TAG]
		});
		const all = ['b', 'c', 'd', 'e', 'a'].map(list);
		expect(manifestFor(all, { id: id('a') })?.list).toBe(all[4]);
		expect(manifestFor(all, { id: id('f') })).toBeUndefined();
	});

	// regression: after "repair the damaged snapshots" the list named ids nothing had any more
	it('finds the list and the parts of a backup that was written again by a repair', () => {
		const list = { id: 'm', paths: [`/${manifestFile(id('a'))}`], tags: [MANIFEST_TAG] };
		const files = { id: id('1'), original: id('a'), paths: [], tags: ['files'] };
		const part = { id: id('2'), original: id('b'), paths: [], tags: ['db'] };
		const all = [files, part, list, { id: id('c'), paths: [], tags: [] }];
		expect(manifestFor(all, files)).toEqual({ list, path: `/${manifestFile(id('a'))}` });
		const text = manifestText(id('a'), [id('b'), id('c')]);
		expect(manifestParts(text, files.id, all)).toEqual({
			found: new Set([id('2'), id('c')]),
			missing: 0
		});
	});
});
