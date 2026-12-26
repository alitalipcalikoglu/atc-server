import { describe, expect, it } from 'vitest';
import { asPageRead, detached, pageReadSignal } from './page-read.js';

describe('page reads', () => {
	it('carry their request signal while it can still be cancelled', async () => {
		const c = new AbortController();
		await asPageRead(c.signal, async () => {
			expect(pageReadSignal()).toBe(c.signal);
			await Promise.resolve();
			expect(pageReadSignal()).toBe(c.signal);
			// shared work belongs to no request
			expect(detached(() => pageReadSignal())).toBeUndefined();
			c.abort();
			// a call started after the browser left is not cancelled at once
			expect(pageReadSignal()).toBeUndefined();
		});
		expect(pageReadSignal()).toBeUndefined();
	});
});
