import { describe, expect, it } from 'vitest';
import { BUSY_RETRY_SECONDS, busyError, handleBusy, isBusy } from './busy.js';
import { CacheBusyError } from './cache.js';
import { HeavyQueueFullError } from './jobs.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

type HandleInput = Parameters<typeof handleBusy>[0];

// regression (49ag): a full cache or a full queue answered a bare 500 (or "agent down")
describe('busy answers', () => {
	it('knows every "too much under way" error, and nothing else', () => {
		expect(isBusy(new CacheBusyError('fs.list'))).toBe(true);
		expect(isBusy(new HeavyQueueFullError())).toBe(true);
		expect(isBusy(new AgentError('busy', 'x'))).toBe(true);
		expect(isBusy(new AgentError('internal', 'x'))).toBe(false);
		expect(isBusy(new Error('boom'))).toBe(false);
	});

	it('gives the page the translated text and marks the request', () => {
		const event = { locals: {} as App.Locals };
		const err = new CacheBusyError('fs.list');
		expect(busyError(err, event)).toEqual({ status: 503, message: err.message });
		expect(event.locals.busy).toBe(true);
		const other = { locals: {} as App.Locals };
		expect(busyError(new Error('boom'), other)).toBeNull();
		expect(other.locals.busy).toBeUndefined();
	});

	it('turns the failed answer into 503 with Retry-After and keeps the body', async () => {
		const locals = { busy: true } as App.Locals;
		const res = await handleBusy({
			event: { locals },
			resolve: () =>
				Promise.resolve(
					new Response(JSON.stringify({ message: 'later' }), {
						status: 500,
						headers: { 'content-type': 'application/json' }
					})
				)
		} as unknown as HandleInput);
		expect(res.status).toBe(503);
		expect(res.headers.get('retry-after')).toBe(String(BUSY_RETRY_SECONDS));
		expect(res.headers.get('content-type')).toBe('application/json');
		expect(await res.json()).toEqual({ message: 'later' });

		const fine = await handleBusy({
			event: { locals: {} as App.Locals },
			resolve: () => Promise.resolve(new Response('x', { status: 500 }))
		} as unknown as HandleInput);
		expect(fine.status).toBe(500);
	});
});
