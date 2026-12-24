// audit 2026-12-23: the minute's rule and the five-minute one each asked every disk on their own
import { expect, it, vi } from 'vitest';

vi.mock('#lib/server/agent/client.js', () => ({ agent: { call: vi.fn() } }));
const { forgetWatchedDisks, watchedRemoteDisks } = await import('./remote-disks.js');

it('reads the disks once for the rules of half a minute', async () => {
	forgetWatchedDisks();
	const read = vi.fn(() => Promise.resolve([]));
	await Promise.all([watchedRemoteDisks(1000, read), watchedRemoteDisks(1000, read)]);
	await watchedRemoteDisks(29_000, read);
	expect(read).toHaveBeenCalledTimes(1);
	await watchedRemoteDisks(31_000, read);
	expect(read).toHaveBeenCalledTimes(2);
	forgetWatchedDisks();
	await watchedRemoteDisks(31_001, read);
	expect(read).toHaveBeenCalledTimes(3);
	forgetWatchedDisks();
});
