import { expect, it, vi } from 'vitest';
import { besideNoBackup } from './backup-gate.js';
import { gate, settledNow } from '#lib/server/platform/turns-testing.js';

const never = new AbortController().signal;

// audit 2026-12-26: a backup beside a restore read a database that was half loaded, and called it good
it('lets a backup wait for a restore, says so, and lets go of one that is stopped', async () => {
	const door = gate();
	const said: string[] = [];
	const first = besideNoBackup(vi.fn(), never, async () => {
		// a backup the restore's own work takes is part of it
		await besideNoBackup(
			(l) => said.push(`own ${l}`),
			never,
			() => Promise.resolve()
		);
		await door.shut;
	});
	const stop = new AbortController();
	const work = vi.fn(() => Promise.resolve('taken'));
	const stopped = besideNoBackup(vi.fn(), stop.signal, work);
	const refused = expect(stopped).rejects.toThrow();
	const backup = besideNoBackup((l) => said.push(l), never, work);
	await settledNow();
	expect(work).not.toHaveBeenCalled();
	expect(said).toEqual([expect.stringMatching(/^waiting: a backup or a restore/)]);
	stop.abort();
	await refused;
	await settledNow();
	expect(work).not.toHaveBeenCalled();
	door.open();
	await first;
	expect(await backup).toBe('taken');
	expect(work).toHaveBeenCalledOnce();
});
