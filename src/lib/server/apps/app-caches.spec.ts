import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '#lib/server/apps/apps.js';
import { appInput } from '#lib/server/apps/app-input.js';
import { cacheUsage, clearCaches, PM_CACHES, sweepAppCaches } from './app-caches.js';
import { deployJobKind } from './deploy-jobs.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { resetJobs, startAnyJob as startJob } from '#lib/server/platform/jobs.js';
import { setSetting } from '#lib/server/settings.js';
import { DEFAULT_MAINTENANCE } from '#lib/server/platform/maintenance-settings.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import {
	buildHome,
	buildUser,
	setSiteBuild,
	siteBuildSchema
} from '#lib/server/sites/site-build.js';
import { createSite, siteInput } from '#lib/server/sites/sites.js';
import { testDb } from '#lib/server/db/db-testing.js';

const MB = 1024 * 1024;
const db = testDb();
vi.mock('#lib/server/db/index.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/db/index.js')>();
	return { ...actual, getDb: () => db };
});

type Call = {
	op: string;
	params: { path?: string; user?: string; cwd?: string; steps?: { cmd: string; args: string[] }[] };
};
/** An agent where each app folder holds `sizes[dir]` bytes in its npm cache until it is cleared. */
function fakeAgent(sizes: Record<string, number>) {
	const calls: Call[] = [];
	const agent = {
		call: (op: string, params: Call['params']) => {
			calls.push({ op, params });
			if (op === 'fs.du') {
				const [dir, cache] = params.path!.split(/\/(?=\.)/);
				if (cache !== '.npm/_cacache' || !sizes[dir])
					return Promise.reject(new AgentError('not_found', 'no such folder'));
				return Promise.resolve({ bytes: sizes[dir], files: 0 });
			}
			if (op === 'job.runSteps') sizes[params.cwd!] = 0;
			return Promise.resolve({ ok: true });
		}
	} as unknown as AgentLike;
	return { agent, calls };
}
const make = (name: string) => createApp(appInput.parse({ name, source: { kind: 'archive' } }), db);

// regression: npm, pnpm, yarn and bun keep every version they ever downloaded in the folder
// of the app; nothing removed any, and nothing showed how much it was
describe('caches of the package managers in the folder of an app', () => {
	beforeEach(() => setSetting('maintenance', { ...DEFAULT_MAINTENANCE, appCacheMb: 500 }, db));
	afterEach(() => {
		resetJobs();
		db.run('DELETE FROM app');
	});

	it('adds up the known folders and removes them as the account of the app', async () => {
		const row = make('Shop');
		const { agent, calls } = fakeAgent({ [row.dir]: 700 * MB });
		expect(await cacheUsage(row, agent)).toBe(700 * MB);
		expect(calls.map((c) => c.params.path)).toEqual(PM_CACHES.map((c) => `${row.dir}/${c}`));
		expect(await clearCaches(row, agent)).toBe(700 * MB);
		const [step] = calls.filter((c) => c.op === 'job.runSteps');
		expect(step.params).toMatchObject({ user: row.user, cwd: row.dir });
		// by name, relative to the folder of the app, never a pattern
		expect(step.params.steps![0]).toMatchObject({
			cmd: '/bin/rm',
			args: ['-rf', '--', ...PM_CACHES]
		});
		expect(await cacheUsage(row, agent)).toBe(0);
	});

	it('empties at night what is above the limit, not what is below or being deployed', async () => {
		const big = make('Big');
		const small = make('Small');
		const busy = make('Busy');
		const sizes = { [big.dir]: 900 * MB, [small.dir]: 100 * MB, [busy.dir]: 900 * MB };
		const { agent, calls } = fakeAgent(sizes);
		let release: (() => void) | undefined;
		startJob(deployJobKind('app', busy.id), () => new Promise<void>((r) => (release = r)), {
			exclusive: true
		});
		expect(await sweepAppCaches({ db, agent })).toEqual({ cleared: 1, bytes: 900 * MB });
		expect(calls.filter((c) => c.op === 'job.runSteps').map((c) => c.params.cwd)).toEqual([
			big.dir
		]);
		expect(sizes).toEqual({ [big.dir]: 0, [small.dir]: 100 * MB, [busy.dir]: 900 * MB });
		release!();
		await new Promise((r) => setTimeout(r, 5));
		// the next night, with the deploy over
		expect(await sweepAppCaches({ db, agent })).toEqual({ cleared: 1, bytes: 900 * MB });
	});

	// regression: only the apps were looked at, and a built site keeps its packages as well
	it('empties the home a site is built in, as the account that builds it', async () => {
		const { id } = createSite(
			siteInput.parse({ name: 'Docs', domains: 'docs.example.com', kind: 'static' }),
			db
		);
		const sizes = { [buildHome(id)]: 900 * MB };
		const { agent, calls } = fakeAgent(sizes);
		expect(await sweepAppCaches({ db, agent })).toEqual({ cleared: 0, bytes: 0 });
		setSiteBuild(
			id,
			siteBuildSchema.parse({ commands: 'npm ci', rootDir: '', output: 'dist' }),
			db
		);
		expect(await sweepAppCaches({ db, agent })).toEqual({ cleared: 1, bytes: 900 * MB });
		expect(calls.find((c) => c.op === 'job.runSteps')?.params).toMatchObject({
			user: buildUser(id),
			cwd: buildHome(id)
		});
	});
});
