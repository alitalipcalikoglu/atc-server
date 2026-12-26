// A restic that was killed leaves its lock in the repository (agent/src/ops/restic-run.ts). On the real
// restic: one killed while it held a shared lock (a backup), one killed while it held the exclusive
// lock (a clean-up). The next backup, clean-up and check of the agent must go through by
// themselves. Root and the installed restic; a repository of its own in a temporary folder.
import { spawn } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getOp } from '../agent/src/ops/registry.js';
import '../agent/src/ops/restic.js';
import type { OpName } from '#lib/shared/agent/ops.js';
import { needs } from './lib.js';

const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = existsSync(RESTIC) && process.getuid?.() === 0;
needs(ready, `stale-locks.real: skipped, it needs root and ${RESTIC}`);

let base = '';
let repo = '';
// A lock is written under a temporary name first (`<id>-tmp-<n>`): a restic killed in that moment
// leaves that file, which is no lock and which nothing waits for (seen in CI).
const locks = (): string[] =>
	readdirSync(`${repo}/locks`).filter((name) => /^[0-9a-f]{64}$/.test(name));

/** Starts restic, ends it with SIGKILL as soon as its lock is in the repository. */
async function killedWithLock(args: string[], stdin: 'open' | 'none'): Promise<void> {
	const before = new Set(locks());
	const child = spawn(RESTIC, ['--insecure-no-password', ...args], {
		env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_CACHE_DIR: `${base}/cache` },
		// a backup of what never ends holds its lock for as long as it is left alone
		stdio: [stdin === 'open' ? 'pipe' : 'ignore', 'ignore', 'ignore']
	});
	const gone = new Promise<void>((done) => child.once('exit', () => done()));
	await expect
		.poll(() => locks().some((name) => !before.has(name)), { timeout: 30_000, interval: 5 })
		.toBe(true);
	child.kill('SIGSTOP');
	child.kill('SIGKILL');
	await gone;
	expect(locks().some((name) => !before.has(name))).toBe(true);
}

const call = (name: OpName, params: Record<string, unknown>): Promise<unknown> => {
	const op = getOp(name)!;
	return op.handler(
		op.params.parse({ repo: { kind: 'local', path: repo, password: '' }, ...params }) as never,
		{ id: 't', emit: () => {}, signal: new AbortController().signal }
	);
};
const keepAll = {
	policy: {
		keepLast: 100,
		keepHourly: 0,
		keepDaily: 0,
		keepWeekly: 0,
		keepMonthly: 0,
		keepYearly: 0
	},
	tags: ['files'],
	prune: true,
	dryRun: false
};

describe.skipIf(!ready)('the lock of a restic that was killed', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), 'atc-real-test-locks-'));
		repo = `${base}/repo`;
		mkdirSync(`${base}/data`);
		writeFileSync(`${base}/data/file`, 'x'.repeat(4096));
		await call('restic.init', {});
		await call('restic.backup', { paths: [`${base}/data`], tags: ['files'] });
	}, 120_000);
	afterAll(() => rmSync(base, { recursive: true, force: true }));

	it('left by a backup does not stop the clean-up and the check that follow', async () => {
		await killedWithLock(
			['backup', '--stdin', '--stdin-filename', 'never', '--tag', 'files'],
			'open'
		);
		await expect(call('restic.forget', keepAll)).resolves.toMatchObject({ ok: true });
		await expect(call('restic.check', {})).resolves.toMatchObject({ ok: true });
		expect(locks()).toEqual([]);
	}, 180_000);

	it('left by a clean-up does not stop the backup that follows', async () => {
		await killedWithLock(['prune', '--max-unused', '0'], 'none');
		await expect(
			call('restic.backup', { paths: [`${base}/data`], tags: ['files'] })
		).resolves.toMatchObject({ ok: true });
		expect(locks()).toEqual([]);
	}, 180_000);

	// reading a file out of a backup went past the run of the others: it did not wait for a lock
	// and told a failure by the exit code of a shell
	it('does not stop reading a file out of a backup, which says what is wrong when it fails', async () => {
		await killedWithLock(['prune', '--max-unused', '0'], 'none');
		const out = `${base}/out`;
		await expect(
			call('restic.dump', { snapshot: 'latest', path: `${base}/data/file`, outFile: out })
		).resolves.toEqual({ ok: true, bytes: 4096 });
		expect(readFileSync(out, 'utf8')).toBe('x'.repeat(4096));
		expect(statSync(out).mode & 0o777).toBe(0o600);
		await expect(
			call('restic.dump', { snapshot: 'latest', path: '/no/such/file', outFile: `${base}/none` })
		).rejects.toMatchObject({
			code: 'exec_failed',
			message: expect.stringMatching(/no\/such|not found|cannot dump/i) as string
		});
		expect(existsSync(`${base}/none`)).toBe(false);
	}, 180_000);
});
