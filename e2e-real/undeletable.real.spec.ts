// The backup server of the store, for real: its own compose file, restic of this server as the one
// that is backed up. What the panel promises of it is tried: the backup goes in and comes out, and
// with everything this server knows nothing in it can be deleted or changed; what is past its time
// is removed by the backup server itself.
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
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
	(JSON.parse(restic('snapshots', '--json')) as { id: string; tags?: string[] }[])
		.map((s) => s.tags?.filter((t) => !/^(set|server|only):/.test(t)))
		.map((tags) => tags?.find((t) => t.startsWith('as:'))?.slice(3) ?? tags?.[0]);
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
		const day = 86_400_000;
		const text = (ago: number) =>
			new Date(Date.now() - ago * day).toISOString().slice(0, 19).replace('T', ' ');
		/** `came`: when its file reached the backup server, by the clock of that one. */
		const save = (tag: string, ago: number, came = ago, host = 'plain') => {
			const out = restic(
				'backup',
				'--json',
				'--host',
				host,
				'--tag',
				tag,
				'--time',
				text(ago),
				`${dir}/data`
			);
			const id = /"snapshot_id":"([0-9a-f]{64})"/.exec(out)![1];
			const file = `/data/web1/snapshots/${id}`;
			compose('exec', '-T', '-e', 'TZ=UTC', 'keeper', 'touch', '-d', text(came), file);
		};
		const [old] = (
			JSON.parse(restic('snapshots', '--json', '--tag', 'old')) as { id: string }[]
		).map((s) => s.id);
		compose(
			'exec',
			'-T',
			'keeper',
			'touch',
			'-d',
			'2020-01-01 00:00:00',
			`/data/web1/snapshots/${old}`
		);
		// regression: the parts of a backup on the last day went one by one, its databases stayed
		// without files or its files without databases
		save('files', 0);
		save('files', 30.5);
		save('db', 30.4);
		save('docker', 31.5);
		save('files,kept', 29.5);
		// regression: the old backups of a server that sends marked ones by now went part by part, on a
		// guess by their dates: files without their databases, databases without their files
		for (const [tag, ago] of [
			['files,as:mixed', 50],
			['db,as:mixed-db', 49],
			['files,as:mixed-last', 29]
		] as const)
			save(tag, ago, ago, 'web');
		// and those that are past their time to the last one go
		save('files,as:over', 50, 50, 'fourth');
		save('db,as:over-db', 45, 45, 'fourth');
		// regression: the time was counted from the newest date, so one backup of the future, which
		// whoever holds this server may add, sent all the others away
		save('future', -4000, 0);
		// regression: a backup that took longer than a day lost its files and kept its databases
		save('files,set:long', 32, 32, 'marked');
		save('db,set:long', 29.9, 29.9, 'marked');
		save('files,set:over', 40, 40, 'marked');
		save('docker,set:over', 30.2, 30.2, 'marked');
		// regression: a clock set back for one backup sent it away as soon as it had come
		save('clock', 900, 0.1);
		save('late', 1, 900);
		/** A backup of a panel of now: its parts, and its list last. */
		const whole = (of: string, set: string, ago: number, more = '', host = 'web') => {
			save(`files,as:${of},${set}`, ago, ago, host);
			save(`manifest,as:${of}-list,${set}${more}`, ago - 0.01, ago - 0.01, host);
		};
		// regression: the time was counted from the newest backup of all. A server whose backups
		// stopped lost its last ones to another one that went on
		whole('stopped', 'server:b,set:b-1', 60, '', 'other');
		whole('stopped-old', 'server:b,set:b-0', 100, '', 'other');
		// so did a choice of what is saved, and backups that broke off sent the good ones away
		whole('one-app', 'server:a,only:shop,set:a-1', 60);
		whole('good', 'server:c,set:c-1', 60, '', 'third');
		whole('cut-old', 'server:c,set:c-0', 50, ',incomplete', 'third');
		whole('cut', 'server:c,set:c-2', 5, ',incomplete', 'third');
		save('files,as:broken,server:c,set:c-3', 1, 1, 'third');
		// old and new backups of one server side by side: the name says whose the old ones are
		whole('now', 'server:a,set:a-2', 0.02);
		whole('next', 'server:d,set:d-1', 0.02, '', 'fourth');
		whole('fresh', 'set:m-1', 0.02, '', 'marked');
		compose('restart', '--timeout', '2', 'keeper');
		await expect
			.poll(() => listed().sort(), { timeout: 90_000, interval: 1000 })
			.toEqual(
				[
					...['clock', 'db', 'db', 'files', 'files', 'files', 'future', 'late', 'new'],
					...['mixed', 'mixed-db', 'mixed-last'],
					...['stopped', 'one-app', 'good', 'cut', 'now', 'next', 'fresh'].flatMap((n) => [
						n,
						`${n}-list`
					]),
					'broken'
				].sort()
			);
		expect(compose('exec', '-T', 'keeper', 'ls', '/cache/cleaned')).toBe('/cache/cleaned');
		restic('check', '--read-data');
	}, 240_000);

	// regression: a keeper that failed every day was not to be seen anywhere
	it('is unhealthy when it could not clean up for days', () => {
		const file = `${dir}/compose.yaml`;
		const test = (parse(readFileSync(file, 'utf8')) as Depot).services.keeper.healthcheck.test[1];
		const health = () => compose('exec', '-T', 'keeper', 'sh', '-c', test.replaceAll('$$', '$'));
		expect(health()).toBe('');
		compose('exec', '-T', 'keeper', 'touch', '-d', '2020-01-01 00:00:00', '/cache/cleaned');
		expect(health).toThrow(/three days/);
	});
});
type Depot = { services: { keeper: { healthcheck: { test: string[] } } } };
