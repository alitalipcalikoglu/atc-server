import { describe, expect, it } from 'vitest';
import { changedSince, revisionOf } from './revision.js';

describe('the revision a form was opened with', () => {
	it('is the same for the same values and another one for others', () => {
		expect(revisionOf({ a: 1 })).toBe(revisionOf({ a: 1 }));
		expect(revisionOf({ a: 1 })).not.toBe(revisionOf({ a: 2 }));
	});
	it('holds back a form of before a change, and takes one without a revision', () => {
		const now = revisionOf({ a: 2 });
		expect(changedSince(revisionOf({ a: 1 }), now)).toBe(true);
		expect(changedSince(now, now)).toBe(false);
		expect(changedSince(undefined, now)).toBe(false);
	});
});
