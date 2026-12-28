// The panel's own build of Caddy put in place of the packaged one and taken back, on the Caddy of an
// installed server: only where the server is thrown away afterwards.
import { copyFile, readdir, rm } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { caddyBin, FILTER_DIR, filterChosen, filterState } from '../agent/src/caddy-bin.ts';
import { exec } from '../agent/src/exec.ts';
import { filterDeps, installFilter, removeFilter } from '../agent/src/ops/caddy-filter.ts';
import { CADDY_FILTER } from '#lib/shared/caddy-filter.js';
import { FILTER_BIN, needs } from './lib.ts';

const ready = process.env.ATC_THROWAWAY === '1' && FILTER_BIN !== null;
const ctx = { emit: () => undefined, signal: new AbortController().signal };
const running = async (): Promise<string> => {
	const pid = (
		await exec('systemctl', ['show', '-p', 'MainPID', '--value', 'caddy'])
	).stdout.trim();
	return (await exec('readlink', [`/proc/${pid}/exe`])).stdout.trim();
};

describe.skipIf(!needs(ready, 'ATC_THROWAWAY and the Caddy of ATC_CADDY_FILTER are needed'))(
	'the own build of Caddy on a server',
	() => {
		it('takes over, goes back when a build does not start, and leaves nothing', async () => {
			const own = `${FILTER_DIR}/${CADDY_FILTER.version}/caddy`;
			const local = {
				...filterDeps(ctx),
				download: (_name: string, to: string) => copyFile(FILTER_BIN ?? '', to)
			};
			expect(await running()).toBe('/usr/bin/caddy');
			expect(await installFilter(ctx, local)).toBe(CADDY_FILTER.version);
			expect(await running()).toBe(own);

			// a build that passes its check and then does not come up
			const broken = {
				...local,
				download: (_name: string, to: string) => copyFile('/usr/bin/false', to),
				check: () => Promise.resolve()
			};
			await removeFilter();
			expect(await running()).toBe('/usr/bin/caddy');
			await expect(installFilter(ctx, broken)).rejects.toThrow('did not start');
			expect(await filterChosen()).toBeNull();
			expect(await running()).toBe('/usr/bin/caddy');

			await installFilter(ctx, local);
			const { version } = CADDY_FILTER;
			expect(await filterState()).toEqual({ active: version, broken: null });
			// regression: only the drop-in was read, whatever became of the program it names
			await rm(own);
			expect(await filterState()).toEqual({
				active: version,
				broken: `${own} is gone or cannot be run`
			});
			// what reads a config is then the program that still runs
			expect((await exec(await caddyBin(), ['list-modules'])).stdout).toContain(
				'http.handlers.waf'
			);
			await installFilter(ctx, local);
			expect(await filterState()).toEqual({ active: version, broken: null });
			await removeFilter();
			expect(await filterState()).toEqual({ active: null, broken: null });
			expect(await running()).toBe('/usr/bin/caddy');
			expect(await readdir(FILTER_DIR).catch(() => null)).toBeNull();
		}, 180_000);
	}
);
