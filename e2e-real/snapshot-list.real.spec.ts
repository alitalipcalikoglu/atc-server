// The snapshot list of a big repository on the real restic: hundreds of snapshots of many long
// paths, several megabytes of `restic snapshots`. Through the agent's operation of this checkout:
// every snapshot arrives once, each page fits well inside one agent frame, and the agent does not
// grow by the size of the list while it reads it. Then the whole way the Backups page takes, through
// the installed agent's socket into the panel's list: what the panel holds of it is measured.
// Prints what it measured (SNAPSHOT LIST: …, PANEL LIST: …). The repository is a throw-away folder;
// nothing else on the server is touched.
import { execFile } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_FRAME_BYTES } from '#lib/shared/agent/protocol.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { SOCKET, type State, needs } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
import { agent } from '#lib/server/agent/client.js';
import { listSnapshots } from '#lib/server/backup/backup-snapshots.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';

const run = promisify(execFile);
const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = existsSync(RESTIC) && process.getuid?.() === 0;
needs(ready, `snapshot-list.real: skipped, it needs root and ${RESTIC}`);

/** Snapshots in the repository; each names PATHS paths of some 450 characters. */
const COUNT = Number(process.env.SNAPSHOT_LIST_COUNT ?? 400);
const PATHS = 40;
/** Repositories listed at the same time: as many as the panel keeps lists of, and more. */
const REPOS = 5;
let base = '';
let repo = '';
let paths: string[] = [];

const restic = (args: string[]) =>
	run(RESTIC, ['--insecure-no-password', ...args], {
		env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_CACHE_DIR: `${base}/cache` },
		maxBuffer: 256 * 1024 * 1024
	});
setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

const agentThere =
	ready && needs(existsSync(SOCKET), `snapshot-list.real: two tests skipped, they need ${SOCKET}`);

describe.skipIf(!ready)('the snapshot list of a big repository', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), 'atc-real-test-list-'));
		repo = `${base}/repo`;
		state.dataDir = base;
		const long = 'd'.repeat(200);
		paths = Array.from({ length: PATHS }, (_, i) => join(base, 'data', long, long, `x${i}`));
		for (const p of paths) {
			mkdirSync(p, { recursive: true });
			writeFileSync(`${p}/f`, p);
		}
		await restic(['init', '-q']);
		// restic opens the repository on each start: in parallel, as many as there are processors
		const width = Math.max(2, availableParallelism());
		for (let i = 0; i < COUNT; i += width)
			await Promise.all(
				Array.from({ length: Math.min(width, COUNT - i) }, () =>
					restic(['backup', '-q', '--no-scan', '--tag', 'files', '--tag', 'listed', ...paths])
				)
			);
	}, 1_800_000);

	afterAll(() => {
		if (base) rmSync(base, { recursive: true, force: true });
	});

	it('sends every snapshot once, in pages that fit a frame, without holding the list', async () => {
		// as 1.50.0 read it: the whole output, parsed and mapped, all held at once
		const before = live();
		const { stdout } = await restic(['snapshots', '--json']);
		const all = (JSON.parse(stdout) as { id: string }[]).map((s) => ({ ...s }));
		const held = live() - before;
		const bytes = Buffer.byteLength(stdout);
		expect(all).toHaveLength(COUNT);
		expect(bytes).toBeGreaterThan(4 * MAX_FRAME_BYTES);

		const { getOp } = await import('../agent/src/ops/registry.js');
		await import('../agent/src/ops/all.js');
		const op = getOp('restic.snapshot-list')!;
		const frames: number[] = [];
		const ids = new Set<string>();
		let rows = 0;
		const start = live();
		let most = 0;
		const started = performance.now();
		const result = await op.handler(
			op.params.parse({ repo: { kind: 'local', path: repo, password: '' } }) as never,
			{
				id: 'list',
				signal: new AbortController().signal,
				emit: (event: string, data: unknown) => {
					const page = (data as { snapshots: ResticSnapshot[] }).snapshots;
					frames.push(Buffer.byteLength(JSON.stringify({ id: 'list', event, data })));
					rows += page.length;
					for (const s of page) ids.add(s.id);
					// what the agent holds while a page leaves: the page and the piece being read
					most = Math.max(most, live() - start);
				}
			}
		);
		const seconds = (performance.now() - started) / 1000;
		console.log(
			`SNAPSHOT LIST: ${COUNT} snapshots, restic output ${MB(bytes)}, ` +
				`${frames.length} pages, largest page ${(Math.max(...frames) / 1024).toFixed(0)} KB, ` +
				`${seconds.toFixed(1)} s, held at most ${MB(most)} (read whole: ${MB(held)})`
		);

		expect(result.count).toBe(COUNT);
		expect(rows).toBe(COUNT);
		expect(ids.size).toBe(COUNT);
		// pages by bytes: several of them, each far inside one frame (a page of 500 would be > 4 MiB)
		expect(frames.length).toBeGreaterThan(1);
		expect(Math.max(...frames)).toBeLessThan(MAX_FRAME_BYTES / 2);
		// the list is never held whole: a few pages at most, far less than the list
		expect(most).toBeLessThan(Math.min(held / 4, 8 * MAX_FRAME_BYTES));
	}, 1_800_000);

	// regression: the panel's side was not measured: the socket, and the whole list it keeps for the page
	it.skipIf(!agentThere)(
		'reaches the panel whole through the agent socket, held at a measured size',
		async () => {
			const { stdout } = await restic(['snapshots', '--json']);
			const bytes = Buffer.byteLength(stdout);
			const big = { id: 'big', name: 'big', spec: { kind: 'local', path: repo, password: '' } };
			const before = live();
			const started = performance.now();
			const list = await listSnapshots(big as unknown as BackupRepo, [], { agent });
			const seconds = (performance.now() - started) / 1000;
			const held = live() - before;
			console.log(
				`PANEL LIST: ${list.length} snapshots through the socket in ${seconds.toFixed(1)} s, ` +
					`the panel holds ${MB(held)} (${(held / list.length / 1024).toFixed(1)} KB each; ` +
					`restic output ${MB(bytes)})`
			);
			expect(list).toHaveLength(COUNT);
			expect(new Set(list.map((s) => s.id)).size).toBe(COUNT);
			// about the list itself: nothing of the way it came is kept
			expect(held).toBeLessThan(bytes * 2);
		},
		1_800_000
	);

	// regression: several big repositories at once were not measured: the memory of the panel and of the
	// agent while they come, and what is left of lists nobody waits for any more
	it.skipIf(!agentThere)(
		'lists several big repositories at once within bounds, and lets go of them when asked to',
		async () => {
			const repos = Array.from({ length: REPOS }, (_, i) => `${base}/repo-${i}`);
			for (const r of repos) cpSync(repo, r, { recursive: true });
			const asRepo = (path: string) =>
				({ id: path, name: path, spec: { kind: 'local', path, password: '' } }) as never;
			const bytes = Buffer.byteLength((await restic(['snapshots', '--json'])).stdout);
			const pid = await agentPid();

			const heap = live();
			const agentStart = rssOf(pid);
			let agentMost = agentStart;
			const start = process.memoryUsage.rss();
			let most = start;
			const watch = setInterval(() => {
				agentMost = Math.max(agentMost, rssOf(pid));
				most = Math.max(most, process.memoryUsage.rss());
			}, 25);
			const started = performance.now();
			// in a function of its own: a variable here would keep the lists while they are measured
			const once = async () => {
				const lists = await Promise.all(repos.map((r) => listSnapshots(asRepo(r), [], { agent })));
				for (const l of lists) expect(new Set(l.map((s) => s.id)).size).toBe(COUNT);
				return live() - heap;
			};
			const held = await once();
			const seconds = (performance.now() - started) / 1000;
			clearInterval(watch);
			await new Promise((r) => setTimeout(r, 50));
			const after = live() - heap;
			console.log(
				`PARALLEL LISTS: ${REPOS} repositories of ${MB(bytes)} in ${seconds.toFixed(1)} s; ` +
					`panel RSS +${MB(most - start)}, held ${MB(held)}, after ${MB(after)}; ` +
					`agent RSS +${MB(agentMost - agentStart)}`
			);
			expect(held).toBeLessThan(REPOS * bytes * 2);
			expect(after).toBeLessThan(bytes);
			// The agent passes pages on; it never holds the lists. What it grows by at most is what is not
			// collected yet: 57 to 98 MB over six runs of the same code. Lists held whole (five times the
			// 20 MB measured above) would come on top of that.
			expect(agentMost - agentStart).toBeLessThan(Math.max(136 * 1024 * 1024, REPOS * bytes));

			// given up at the first page of each: the callers hear it at once, restic ends, and the
			// agent takes the same work again
			const stop = new AbortController();
			const given = repos.map((r) => listSnapshots(asRepo(r), [], { agent }, stop.signal));
			await vi.waitFor(async () => expect(await resticOn(base)).toBeGreaterThan(0), {
				timeout: 20_000,
				interval: 20
			});
			stop.abort();
			for (const g of await Promise.allSettled(given))
				expect(g).toMatchObject({ status: 'rejected', reason: { code: 'cancelled' } });
			await vi.waitFor(async () => expect(await resticOn(base)).toBe(0), { timeout: 20_000 });
			expect(await listSnapshots(asRepo(repos[0]), [], { agent })).toHaveLength(COUNT);
			expect(live() - heap).toBeLessThan(bytes * 2);
		},
		1_800_000
	);
});

const agentPid = async (): Promise<number> =>
	Number((await run('systemctl', ['show', '-p', 'MainPID', '--value', 'atc-agent'])).stdout);
const rssOf = (pid: number): number =>
	Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]) * 1024;
/** Restic processes that work on a repository below `dir` (it is in their environment). */
async function resticOn(dir: string): Promise<number> {
	const { stdout } = await run('pgrep', ['-x', 'restic']).catch(() => ({ stdout: '' }));
	return stdout
		.split('\n')
		.filter(Boolean)
		.filter((pid) => {
			try {
				return readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`RESTIC_REPOSITORY=${dir}/`);
			} catch {
				return false;
			}
		}).length;
}

/** The heap in use once the garbage is gone. */
function live(): number {
	gc();
	return process.memoryUsage().heapUsed;
}
