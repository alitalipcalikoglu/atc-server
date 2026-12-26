// quality review 2026-12-26: a restic cancelled while the stale locks were cleared before it was
// started all the same. Its listener came to a signal that had fired already, so nothing could stop
// it any more: a clean-up nobody wanted ran to its end and held the repository
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

const run = vi.hoisted(() => ({ started: [] as string[], onUnlock: (): void => undefined }));
const root = mkdtempSync(join(tmpdir(), 'restic-unlock-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

vi.mock('node:child_process', async (actual) => {
	const real = await actual<typeof import('node:child_process')>();
	return {
		...real,
		spawn: (cmd: string, args: string[], opts: object) => {
			const line = [cmd, ...args].join(' ');
			run.started.push(line);
			if (line.includes('unlock')) run.onUnlock();
			return real.spawn('true', [], { ...opts, env: process.env });
		}
	};
});
vi.mock('node:fs/promises', async (actual) => {
	const real = await actual<typeof import('node:fs/promises')>();
	const at = (path: string) => (/^\/(run|var\/cache)\//.test(path) ? join(root, path) : path);
	return {
		...real,
		mkdir: (path: string, o?: object) => real.mkdir(at(path), o),
		writeFile: (path: string, data: string, o?: object) => real.writeFile(at(path), data, o),
		rm: (path: string, o?: object) => real.rm(at(path), o)
	};
});

await import('./restic.ts');
const { callOp } = await import('./op-call.ts');
const { withSignal } = await import('../cancel.ts');

it('a run cancelled while the locks are cleared is not started', async () => {
	const stop = new AbortController();
	run.onUnlock = () => stop.abort();
	await expect(
		withSignal(stop.signal, () =>
			callOp(
				'restic.check',
				{ repo: { kind: 'local', path: '/var/backups/none', password: 'not-a-real-one' } },
				undefined,
				{ signal: stop.signal }
			)
		)
	).rejects.toMatchObject({ code: 'cancelled' });
	expect(run.started.filter((l) => l.includes('unlock'))).toHaveLength(1);
	expect(run.started.filter((l) => l.includes(' check'))).toEqual([]);
});
