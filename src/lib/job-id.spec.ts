import { expect, it } from 'vitest';
import { jobIdOf } from './job-id.js';

it('is the id of a started job, and nothing where none was started', () => {
	expect(jobIdOf({ jobId: 'a1' })).toBe('a1');
	for (const none of [undefined, {}, { jobId: '' }, { jobId: null }, { jobId: 7 }])
		expect(jobIdOf(none)).toBeNull();
});
