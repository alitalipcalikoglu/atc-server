import { describe, expect, it } from 'vitest';
import { groupWrites } from './release-writes.js';

describe('groupWrites', () => {
	it('groups new files by folder and merges sub-folders into their parent', () => {
		expect(
			groupWrites([
				'./public/uploads/a.png',
				'./public/uploads/2026/12/b.png',
				'./data/app.db',
				'./app.sqlite',
				'./app.sqlite-wal',
				'./app.sqlite-shm'
			])
		).toEqual([
			{ path: 'data', files: 1 },
			{ path: 'app.sqlite', files: 3 },
			{ path: 'public/uploads', files: 2 }
		]);
	});

	it('leaves out what is no path inside the release', () => {
		expect(groupWrites(['', './', '../etc/passwd'])).toEqual([]);
	});
});
