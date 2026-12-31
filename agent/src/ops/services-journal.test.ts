// Following the journal, with a script in the place of journalctl.
import { expect, it, vi } from 'vitest';

const journalctl = vi.hoisted(() => ({ script: '' }));
vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		spawn: (cmd: string, args: string[], o: import('node:child_process').SpawnOptions) =>
			cmd === 'journalctl'
				? real.spawn('sh', ['-c', journalctl.script], o)
				: real.spawn(cmd, args, o)
	};
});
await import('./services.ts');
const { callOp } = await import('./op-call.ts');

const follow = (script: string, signal = new AbortController().signal) => {
	journalctl.script = script;
	return callOp('journal.follow', { unit: 'ssh.service' }, undefined, { signal });
};

// regression: a journal that could not be read was answered as one that is over, and the page waited
// for lines that would never come
it('fails with what journalctl said', async () => {
	await expect(follow('echo "No journal files were found." >&2; exit 1')).rejects.toMatchObject({
		code: 'exec_failed',
		message: expect.stringContaining('No journal files were found.') as unknown
	});
});

it('ends without an error when nobody reads it any more', async () => {
	const stop = new AbortController();
	setTimeout(() => stop.abort(), 100);
	expect(await follow('sleep 30', stop.signal)).toEqual({ ended: true });
});
