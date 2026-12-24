// A run of its own on the real systemd (agent/src/detached.ts): what a package upgrade is started
// as. Its reader leaves in the middle, as an agent that is replaced does; the run goes on, and the
// next reader gets the rest and the way it ended. Harmless commands only; the unit is taken away.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { followDetached, forget, readState, startDetached } from '../agent/src/detached.js';
import { needs } from './lib.js';

const ready = existsSync('/run/systemd/system') && process.getuid?.() === 0;
needs(ready, 'detached.real: skipped, it needs root and systemd');

describe.skipIf(!ready)('a run that outlives its reader', () => {
	it('goes on when the reader leaves and tells the next one the rest and its end', async () => {
		const unit = `atc-real-detached-${process.pid}.service`;
		const dir = await mkdtemp('/run/atc-real-detached-');
		const log = join(dir, 'run.log');
		const script = join(dir, 'run.sh');
		try {
			expect(await readState(unit)).toEqual({ state: 'none' });
			await writeFile(
				script,
				'echo one; echo "env:$ATC_REAL"; sleep 3; echo two; echo three >&2; exit 7\n',
				{ mode: 0o700 }
			);
			await startDetached(unit, '/bin/sh', [script], {
				log,
				env: { ATC_REAL: 'yes' },
				// the first fails and is passed over, the second writes before the run
				before: [['/bin/false'], ['/bin/echo', 'first']],
				properties: ['Nice=19', 'TimeoutStartSec=infinity']
			});
			// a second start under the name is the caller's business: the unit is there and runs
			expect(await readState(unit)).toEqual({ state: 'running' });

			const stop = new AbortController();
			const seen: string[] = [];
			const left = followDetached(unit, log, {
				onLine: (line) => {
					seen.push(line);
					if (line === 'env:yes') stop.abort();
				},
				signal: stop.signal,
				everyMs: 100
			});
			await expect(left).resolves.toBeNull();
			expect(seen).toEqual(['first', 'one', 'env:yes']);
			// nobody reads, and it runs on
			expect(await readState(unit)).toEqual({ state: 'running' });

			const rest: string[] = [];
			const end = await followDetached(unit, log, {
				after: seen.length,
				onLine: (line, replayed) => void (replayed || rest.push(line)),
				signal: new AbortController().signal,
				everyMs: 100
			});
			expect(end).toEqual({ code: 7, result: 'exit-code', lines: 5 });
			expect(rest).toEqual(['two', 'three']);
			// its end stays readable until it is taken away
			expect(await readState(unit)).toEqual({ state: 'ended', code: 7, result: 'exit-code' });
			expect((await readFile(log, 'utf8')).split('\n').filter(Boolean)).toHaveLength(5);
			await forget(unit);
			expect(await readState(unit)).toEqual({ state: 'none' });

			// one that ends well stays readable too
			await startDetached(unit, '/bin/true', [], { log });
			const ok = await followDetached(unit, log, {
				onLine: () => undefined,
				signal: new AbortController().signal,
				everyMs: 100
			});
			expect(ok).toEqual({ code: 0, result: 'success', lines: 0 });
		} finally {
			await forget(unit);
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);
});
