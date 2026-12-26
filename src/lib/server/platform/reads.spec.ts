// audit 2026-12-23: pages drew "no container", "not installed" and empty lists when the server had
// not answered at all
import { describe, expect, it } from 'vitest';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { pageReads } from './reads.js';

describe('the reads of a page', () => {
	it('gives the answers and no reason when every question was answered', async () => {
		const reads = pageReads('test');
		expect(await reads.or(Promise.resolve([1, 2]), [])).toEqual([1, 2]);
		expect(reads.error).toBeNull();
	});

	it('keeps the page up with the fallback and the reason of the first question that failed', async () => {
		const reads = pageReads('test');
		expect(
			await reads.or(Promise.reject(new AgentError('timeout', 'docker.containers')), null)
		).toBeNull();
		expect(await reads.or(Promise.reject(new Error('second')), [])).toEqual([]);
		expect(await reads.or(Promise.resolve('fine'), '')).toBe('fine');
		expect(reads.error).toBe('Sunucudan zamanında yanıt gelmedi. Yeniden deneyin.');
	});
});
