import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ run: null as (() => Promise<unknown>) | null, passes: 0 }));
vi.mock('#lib/server/platform/scheduler.js', () => ({
	schedule: (_name: string, _expr: string, run: () => Promise<unknown>) => (state.run = run)
}));
vi.mock('./rules.js', () => ({ startRules: () => undefined }));
vi.mock('./outbox.js', async (importActual) => ({
	...(await importActual<typeof import('./outbox.js')>()),
	// a pass with a send that hangs
	processOutbox: () => {
		state.passes++;
		return new Promise(() => undefined);
	}
}));

import { startNotifications } from './index.js';

// regression: the scheduler skips a task that still runs, so waiting for a hanging send here held
// back every other channel's next messages
it('the minute task does not wait for the sends', async () => {
	startNotifications();
	await state.run!();
	await state.run!();
	expect(state.passes).toBe(2);
});
