// The backup server of the store, for real: its own compose file, restic of this server as the one
// that is backed up. What the panel promises of it is tried: the backup goes in and comes out, and
// with everything this server knows nothing in it can be deleted or changed; what is past its time
// is removed by the backup server itself.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OpName, OpParams, ResticRepo } from '#lib/shared/agent/ops.js';
import { docker, needs, quietly, runOp } from './lib.js';
import '../agent/src/ops/all.js';

const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
const ready = existsSync(RESTIC) && process.getuid?.() === 0;
needs(ready, `undeletable.real: skipped, it needs root, Docker and ${RESTIC}`);

const PROJECT = 'atc-real-test-depot';
let dir = '';
let repo: Extract<ResticRepo, { kind: 'rest' }>;
const compose = (...args: string[]) =>
	docker('compose', '-p', PROJECT, '-f', `${dir}/compose.yaml`, ...args);
const run = <N extends OpName>(op: N, params: Omit<OpParams<N>, 'repo'>) =>
	runOp(op, { ...params, repo } as unknown as OpParams<N>);
const restic = (...args: string[]) =>
	execFileSync(RESTIC, args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: {
			...process.env,
			RESTIC_REPOSITORY: `rest:${repo.url}/`,
			RESTIC_REST_USERNAME: repo.user,
			RESTIC_REST_PASSWORD: repo.secret,
			RESTIC_PASSWORD: repo.password,
			RESTIC_CACHE_DIR: `${dir}/cache`
		}
	});
const listed = () =>
	(JSON.parse(restic('snapshots', '--json')) as { id: string; tags?: string[] }[]).map(
		(s) => s.tags?.[0]
	);
const ask = (method: string, path: string, body?: string) =>
	fetch(`${repo.url}/${path}`, {
		method,
		body,
		headers: {
			authorization: `Basic ${Buffer.from(`${repo.user}:${repo.secret}`).toString('base64')}`
		}
	});

describe.skipIf(!ready)('the backup server of the store', () => {
	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), 'atc-real-test-depot-'));
		cpSync('src/lib/server/store/builtin/restic-server/compose.yaml', `${dir}/compose.yaml`);
		writeFileSync(
			`${dir}/.env`,
			"DEPOT_USER='web1'\nDEPOT_PASSWORD='p$ss w0rd'\nBACKUP_PASSWORD='repo-password-1'\nKEEP_DAYS='30'\nTIMEZONE='Europe/Istanbul'\n"
		);
		mkdirSync(`${dir}/data`);
		writeFileSync(`${dir}/data/file`, 'saved');
		compose('up', '-d', '--quiet-pull');
		const id = compose('ps', '-q', 'server');
		const ip = docker(
			'inspect',
			'-f',
			'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
			id
		);
		repo = {
			kind: 'rest',
			url: `http://${ip}:8000/web1`,
			user: 'web1',
			secret: 'p$ss w0rd',
			undeletable: 'no',
			password: 'repo-password-1'
		};
		await vi.waitFor(
			async () => {
				expect((await fetch(`http://${ip}:8000/healthz`)).status).toBe(204);
			},
			{ timeout: 60_000, interval: 500 }
		);
	}, 300_000);
	afterAll(() => {
		quietly(() => compose('down', '-v', '--timeout', '5'));
		rmSync(dir, { recursive: true, force: true });
	});

	it('takes a backup and gives it back', async () => {
		expect(await run('restic.init', { ownFolder: true })).toMatchObject({
			existed: false,
			appendOnly: true
		});
		expect(await run('restic.open', {})).toMatchObject({ appendOnly: true });
		await run('restic.backup', {
			paths: [`${dir}/data`],
			exclude: [],
			tags: ['new']
		});
		restic('backup', '--tag', 'old', '--time', '2020-01-01 00:00:00', `${dir}/data`);
		await expect(run('restic.check', {})).resolves.toMatchObject({ ok: true, errors: 0 });
		restic('restore', 'latest', '--target', `${dir}/out`);
		expect(existsSync(`${dir}/out${dir}/data/file`)).toBe(true);
	}, 180_000);

	it('lets nothing be deleted or changed with all this server knows', async () => {
		const ids = (JSON.parse(restic('snapshots', '--json')) as { id: string }[]).map((s) => s.id);
		await expect(run('restic.forget-snapshots', { snapshots: ids, prune: true })).rejects.toThrow();
		expect(() => restic('forget', '--prune', ...ids)).toThrow();
		for (const path of [`snapshots/${ids[0]}`, 'config', 'keys/' + '0'.repeat(64)])
			expect((await ask('DELETE', path)).status, path).toBe(403);
		expect((await ask('POST', `snapshots/${ids[0]}`, 'x')).status).toBe(403);
		expect((await ask('POST', 'config', 'x')).status).toBe(403);
		expect(listed().sort()).toEqual(['new', 'old']);
		await expect(
			runOp('restic.open', { repo: { ...repo, secret: 'wrong' } })
		).rejects.toMatchObject({ code: 'forbidden' });
	}, 180_000);

	it('removes what is past its time by itself, and only that', async () => {
		compose('restart', '--timeout', '2', 'keeper');
		await expect.poll(listed, { timeout: 90_000, interval: 1000 }).toEqual(['new']);
		restic('check', '--read-data');
	}, 180_000);
});
