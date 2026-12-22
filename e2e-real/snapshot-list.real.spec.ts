// The snapshot list of a big repository on the real restic: hundreds of snapshots of many long
// paths, several megabytes of `restic snapshots`. Through the agent's operation of this checkout:
// every snapshot arrives once, each page fits well inside one agent frame, and the agent does not
// grow by the size of the list while it reads it. Then the whole way the Backups page takes, through
// the installed agent's socket into the panel's list: what the panel holds of it is measured.
// Prints what it measured (SNAPSHOT LIST: …, PANEL LIST: …). The repository is a throw-away folder;
// nothing else on the server is touched.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_FRAME_BYTES } from '#lib/shared/agent/protocol.js';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { SOCKET, type State } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
import { agent } from '#lib/server/agent/client.js';
import { listSnapshots } from '#lib/server/backups.js';
import type { BackupRepo } from '#lib/server/backup-repos.js';

const run = promisify(execFile);
const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = existsSync(RESTIC) && process.getuid?.() === 0;
if (!ready) console.warn(`snapshot-list.real: skipped, it needs root and ${RESTIC}`);

/** Snapshots in the repository; each names PATHS paths of some 450 characters. */
const COUNT = Number(process.env.SNAPSHOT_LIST_COUNT ?? 400);
const PATHS = 40;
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
		await import('../agent/src/ops/restic.js');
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

	// review: the panel's side was not measured: the socket, and the whole list it keeps for the page
	it.skipIf(!existsSync(SOCKET))(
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
});

/** The heap in use once the garbage is gone. */
function live(): number {
	gc();
	return process.memoryUsage().heapUsed;
}
