// audit 2026-12-23: the end of one job loaded the same page data two or three times
import { describe, expect, it } from 'vitest';
import { createKnownJobs } from './known-jobs.js';

describe('the jobs a page has loaded its data for', () => {
	it('knows a job from the moment its reload starts, and one that waited once it ran', () => {
		const jobs = createKnownJobs();
		jobs.done('j1');
		expect(jobs.isDone('j1')).toBe(true);
		jobs.wait('j2');
		expect(jobs.isDone('j2')).toBe(false);
		jobs.settle();
		expect(jobs.isDone('j2')).toBe(true);
		// a waiting reload that something else covered says nothing about its job
		jobs.wait('j3');
		jobs.dropWaiting();
		jobs.settle();
		expect(jobs.isDone('j3')).toBe(false);
	});

	it('keeps a bounded list, the newest in it', () => {
		const jobs = createKnownJobs(3);
		for (const id of ['a', 'b', 'c', 'd']) jobs.done(id);
		expect(['a', 'b', 'c', 'd'].map((id) => jobs.isDone(id))).toEqual([false, true, true, true]);
	});
});
