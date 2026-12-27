// What the product takes from a server at its busiest: five big repositories listed at once, as
// many sign-ins as the line lets in, a backup and the Docker reads, all together. Measured: the
// memory of the agent's service with the restic processes in it, of the background workers, and of
// this process, which does the panel's part. The sum must leave room on the smallest server the
// documentation names (1 GB). A hosted application (a small web service with work of its own for each
// request) and the panel's own page answer meanwhile: heavy work must not hold them up. Prints what
// it measured (MEMORY MIX: …, HOSTED APP: …).
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { BusyError } from '#lib/server/platform/busy.js';
import { hashPassword, verifyHash } from '#lib/server/security/password.js';
import { WORKER_SLICE } from '../agent/src/worker.js';

const run = promisify(execFile);
const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = existsSync(SOCKET) && existsSync(RESTIC) && process.getuid?.() === 0;
needs(ready, `memory-mix.real: skipped, it needs root, the agent and ${RESTIC}`);

const REPOS = 5;
const SNAPSHOTS = 200;
const DATA_MB = 300;
/** Of the 1024 MB of the smallest server: the rest is for the system, Docker and the sites. */
const BUDGET_MB = 512;
const MB = 1024 * 1024;
const APP = `atc-real-test-app-${process.pid}`;
const APP_PORT = randomInt(20_000, 29_000);
/** What a hosted application may answer in at worst while all of it runs (95 of 100 requests). */
const APP_P95_MS = 250;

let base = '';
const repoOf = (i: number) => ({ kind: 'local' as const, path: `${base}/repo-${i}`, password: '' });
const restic = (args: string[]) =>
	run(RESTIC, ['--insecure-no-password', ...args], {
		env: {
			...process.env,
			RESTIC_REPOSITORY: `${base}/repo-0`,
			RESTIC_CACHE_DIR: `${base}/cache`
		}
	});
/** Memory nobody can take back: page cache does not count. */
const anon = (group: string): number => {
	try {
		const text = readFileSync(`/sys/fs/cgroup/system.slice/${group}/memory.stat`, 'utf8');
		return Number(/^anon (\d+)/m.exec(text)?.[1] ?? 0);
	} catch {
		return 0;
	}
};
const now = () => ({
	agent: anon('atc-agent.service'),
	workers: anon(WORKER_SLICE),
	panel: process.memoryUsage.rss()
});

/** Asks `url` twenty times a second until stopped; the time of each answer. */
function ask(url: string) {
	const times: number[] = [];
	let failed = 0;
	const open: Promise<unknown>[] = [];
	const timer = setInterval(() => {
		const t = performance.now();
		open.push(
			fetch(url, { signal: AbortSignal.timeout(10_000) }).then(
				async (r) => {
					await r.text();
					if (r.ok) times.push(performance.now() - t);
					else failed++;
				},
				() => failed++
			)
		);
	}, 50);
	return async () => {
		clearInterval(timer);
		await Promise.all(open);
		times.sort((a, b) => a - b);
		const at = (p: number) => times[Math.floor((times.length - 1) * p)] ?? Infinity;
		return { n: times.length, failed, p50: at(0.5), p95: at(0.95), max: at(1) };
	};
}

describe.skipIf(!ready)('the memory of everything at once', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), 'atc-real-test-mix-'));
		state.dataDir = base;
		const long = 'd'.repeat(200);
		const paths = Array.from({ length: 40 }, (_, i) => join(base, 'src', long, long, `x${i}`));
		for (const p of paths) {
			mkdirSync(p, { recursive: true });
			writeFileSync(`${p}/f`, p);
		}
		await restic(['init', '-q']);
		const width = Math.max(2, availableParallelism());
		for (let i = 0; i < SNAPSHOTS; i += width)
			await Promise.all(
				Array.from({ length: width }, () => restic(['backup', '-q', '--no-scan', ...paths]))
			);
		for (let i = 1; i < REPOS; i++)
			cpSync(`${base}/repo-0`, `${base}/repo-${i}`, { recursive: true });
		mkdirSync(`${base}/data`);
		for (let i = 0; i < DATA_MB / 10; i++) writeFileSync(`${base}/data/${i}`, randomBytes(10 * MB));
		// a service beside the panel's, as a hosted application is: outside the workers' slice
		const app = `require('http').createServer((q, r) => {
			const h = require('crypto').createHash('sha256');
			for (let i = 0; i < 200; i++) h.update(require('fs').readFileSync('${base}/src/hosted'));
			r.end(h.digest('hex'));
		}).listen(${APP_PORT}, '127.0.0.1')`;
		writeFileSync(`${base}/src/hosted`, randomBytes(16 * 1024));
		await run('systemd-run', [
			'--quiet',
			'--collect',
			`--unit=${APP}`,
			process.execPath,
			'-e',
			app
		]);
		await vi.waitFor(
			async () => expect((await fetch(`http://127.0.0.1:${APP_PORT}`)).ok).toBe(true),
			{
				timeout: 20_000,
				interval: 200
			}
		);
		await run('docker', ['pull', '-q', 'busybox:1.36']);
	}, 1_200_000);

	afterAll(async () => {
		await run('systemctl', ['stop', APP]).catch(() => undefined);
		await run('docker', ['rmi', '-f', APP]).catch(() => undefined);
		if (base) rmSync(base, { recursive: true, force: true });
	});

	it('stays inside the budget of a 1 GB server', async () => {
		const hash = await hashPassword('correct horse battery');
		const url = `http://127.0.0.1:${APP_PORT}`;
		const health = `http://127.0.0.1:${process.env.PORT ?? 3900}/api/health`;
		const quiet = ask(url);
		await new Promise((r) => setTimeout(r, 4000));
		const calm = await quiet();
		const busyApp = ask(url);
		const busyPanel = ask(health);
		const build = `FROM busybox:1.36
RUN dd if=/dev/urandom bs=1M count=200 2>/dev/null | sha256sum && dd if=/dev/zero of=/big bs=1M count=200
`;
		const before = now();
		const most = { ...before, sum: 0 };
		const look = () => {
			const n = now();
			for (const k of ['agent', 'workers', 'panel'] as const) most[k] = Math.max(most[k], n[k]);
			// of the panel's part only what the work adds: this process carries the test tools too
			most.sum = Math.max(most.sum, n.agent + n.workers + n.panel - before.panel);
		};
		const watch = setInterval(look, 20);
		const signIns = async () => {
			const all = await Promise.allSettled(
				Array.from({ length: 40 }, (_, i) => verifyHash(hash, `wrong ${i}`, { first: i % 2 === 0 }))
			);
			const refused = all.filter((r) => r.status === 'rejected');
			for (const r of refused) expect(r.reason).toBeInstanceOf(BusyError);
			return all.length - refused.length;
		};
		const lists = Promise.all(
			Array.from({ length: REPOS }, async (_, i) => {
				const repo = { id: `r${i}`, name: `r${i}`, spec: repoOf(i) };
				return (await listSnapshots(repo as never, [], { agent })).length;
			})
		);
		const [counts, checked, backup] = await Promise.all([
			lists,
			signIns(),
			agent.call(
				'restic.backup',
				{ repo: repoOf(0), paths: [`${base}/data`], exclude: [], tags: ['mix'] },
				{ timeoutMs: 600_000 }
			),
			// a dump of a database, as its backup streams it
			agent.call(
				'restic.backup',
				{
					repo: repoOf(1),
					stdinCommand: ['head', '-c', String(200 * MB), '/dev/urandom'],
					stdinFilename: '/db/dump.sql',
					tags: ['db']
				} as never,
				{ timeoutMs: 600_000 }
			),
			new Promise<void>((done, fail) => {
				const args = ['build', '-q', '--no-cache', '-t', APP, '-'];
				const child = execFile('docker', args, (e) => (e ? fail(new Error(e.message)) : done()));
				child.stdin?.end(build);
			}),
			agent.call('docker.containers', { all: true } as never, { timeoutMs: 60_000 }),
			agent.call('docker.images', {}, { timeoutMs: 60_000 })
		]).finally(() => clearInterval(watch));
		look();
		const [app, panel] = [await busyApp(), await busyPanel()];
		const ms = (r: typeof app) =>
			`p50 ${r.p50.toFixed(0)} ms, p95 ${r.p95.toFixed(0)} ms, max ${r.max.toFixed(0)} ms (${r.n})`;
		console.log(`HOSTED APP: calm ${ms(calm)}; busy ${ms(app)}; the panel meanwhile ${ms(panel)}`);
		const mb = (n: number) => `${Math.round(n / MB)} MB`;
		console.log(
			`MEMORY MIX: together at most ${mb(most.sum)}; agent with restic ${mb(most.agent)} ` +
				`(idle ${mb(before.agent)}), workers ${mb(most.workers)}, ` +
				`panel's part +${mb(most.panel - before.panel)}; ${checked} sign-ins checked`
		);
		for (const c of counts) expect(c).toBeGreaterThanOrEqual(SNAPSHOTS);
		expect(backup.snapshotId).toBeTruthy();
		expect(checked).toBeLessThan(40);
		expect(app.failed + panel.failed).toBe(0);
		expect(app.p95).toBeLessThan(APP_P95_MS);
		expect(most.sum).toBeLessThan(BUDGET_MB * MB);
	}, 1_200_000);
});
