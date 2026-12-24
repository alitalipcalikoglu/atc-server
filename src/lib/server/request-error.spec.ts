// audit 2026-12-23: an unexpected failure had nothing the reader could quote
import { describe, expect, it } from 'vitest';
import { newErrorId, reportFailure } from './request-error.js';

describe('a request that failed unexpectedly', () => {
	it('gets an id that is in the log line, with the method, and in the answer', () => {
		const lines: [Record<string, unknown>, string][] = [];
		const failure = new Error('no such table: apps');
		const answer = reportFailure(
			failure,
			{
				url: new URL('https://panel.test/apps/7?tab=logs'),
				request: new Request('https://panel.test/apps/7?tab=logs', { method: 'POST' })
			},
			{ error: (fields, message) => void lines.push([fields, message]) }
		);
		expect(answer.id).toMatch(/^[0-9a-f]{8}$/);
		// what failed is in the log and nowhere on the page
		expect(answer).toEqual({ status: 500, message: 'Internal Error', id: answer.id });
		expect(lines).toEqual([
			[{ err: failure, errorId: answer.id, method: 'POST', path: '/apps/7' }, 'request failed']
		]);
	});

	it('gives every failure an id of its own', () => {
		expect(new Set(Array.from({ length: 200 }, newErrorId)).size).toBe(200);
	});
});
