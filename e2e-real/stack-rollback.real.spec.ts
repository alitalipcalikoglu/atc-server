// A restore of a Docker stack that is taken back, on the real engine and the real agent: a stack of
// two services on images built here (one of two replicas, its image from a YAML anchor), backed up;
// then deployed again with newer data while its image tag moves on to another image, and one
// replica stopped by hand; the restore's containers cannot start (their port is taken), so the
// restore is taken back. The old containers must be there again with the very images they ran (not
// the tag's new one) and with the newer data, the stopped one still stopped, and the stack's own
// compose file untouched.
// Everything it makes carries the `atc-real-test-` prefix and is removed at the end, also on
// failure; other containers on the server are only read.
import { randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '#lib/server/db/index.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { docker, PANEL_ENV, quietly, SOCKET, type State, needs } from './lib.js';

const state = vi.hoisted((): State => ({ dataDir: '', appKey: '', db: null }));
vi.mock('#lib/server/config.js', async (importActual) => {
	const { configOf } = await import('./lib.js');
	return {
		config: configOf((await importActual<typeof import('#lib/server/config.js')>()).config, state)
	};
});
vi.mock('#lib/server/db/index.js', async (importActual) => ({
	...(await importActual<typeof import('#lib/server/db/index.js')>()),
	getDb: () => state.db
}));
const caddyCalls = vi.hoisted((): { op: string; params: unknown }[] => []);
vi.mock('#lib/server/agent/client.js', async (importActual) => {
	const actual = await importActual<typeof import('#lib/server/agent/client.js')>();
	const { checkoutAgent, withoutCaddy } = await import('./lib.js');
	const installed = withoutCaddy(actual.agent, caddyCalls);
	const here = await checkoutAgent();
	// the operations a restore uses as they are in this checkout; the rest through the installed agent
	const call = ((op: string, ...rest: unknown[]) =>
		(/^(docker|fs|sqlite|restic)\./.test(op) ? here : installed).call(
			...([op, ...rest] as unknown as Parameters<AgentLike['call']>)
		)) as AgentLike['call'];
	return { ...actual, agent: { call } };
});

import { createDb, runMigrations } from '#lib/server/db/index.js';
import { agent } from '#lib/server/agent/client.js';
import { connectRepo } from '#lib/server/backup/backup-connect.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { listDockerSources } from '#lib/server/backup/docker-sources.js';
import { lastRun, listRestores } from '#lib/server/backup/backup-runs.js';
import { restoreFiles } from '#lib/server/backup/restore-folders.js';
import { runBackup } from '#lib/server/backup/backups.js';
import type { BackupRepo } from '#lib/server/backup/backup-repos.js';
import { sourceTag } from '#lib/server/backup/backup-docker.js';
import { createStack, getStack, stackJob, updateStack } from '#lib/server/docker/stacks.js';
import { follow, type Job } from '#lib/server/platform/jobs.js';
import { restoreItem } from '#lib/server/backup/restore-item.js';

const ready = existsSync(SOCKET) && process.getuid?.() === 0;
needs(ready, `stack-rollback.real: skipped, it needs root and the agent socket ${SOCKET}`);

const NAME = `atc-real-test-${randomBytes(3).toString('hex')}`;
const STACK = `${NAME}-roll`;
const INCLUDED = `${NAME}-incl`;
const IMAGE = `${NAME}-app:1`;
const TAG = `${NAME}-incl:1`;
const PORT = randomInt(20_000, 29_000);
const lines: string[] = [];
const run = (job: Job) => follow(job, (l) => lines.push(l));

/** An image built here (no digest anywhere), told apart by its label; its id. */
const build = (label: string) => {
	execFileSync('docker', ['build', '-q', '-t', `${NAME}-${label}`, '-'], {
		input: `FROM busybox:1.36\nLABEL check=${label}\nCMD ["sleep","3600"]\n`,
		stdio: ['pipe', 'pipe', 'pipe']
	});
	return docker('image', 'inspect', '-f', '{{.Id}}', `${NAME}-${label}`);
};
const compose = (port: boolean) => `x-app: &app
  image: ${IMAGE}
  volumes:
    - data:/data
services:
  web:
    image: ${IMAGE}
${port ? `    ports:\n      - "127.0.0.1:${PORT}:8080"\n` : ''}    volumes:
      - data:/data
  worker:
    <<: *app
    deploy:
      replicas: 2
volumes:
  data:
`;
const container = (service: string, n = 1) => `${STACK}-${service}-${n}`;
const imageOf = (service: string, n = 1) =>
	docker('inspect', '-f', '{{.Image}}', container(service, n));
const stateOf = (service: string, n = 1) =>
	docker('inspect', '-f', '{{.State.Status}}', container(service, n));
/** Files with a name as the panel gives its own temporary ones. */
const ownFiles = (dir: string) => readdirSync(dir).filter((f) => /^\.(atc|compose-new)-/.test(f));
const data = () => docker('exec', container('web'), 'cat', '/data/v');

let base = '';
let repo: BackupRepo;
let db: Db;
let oldImage = '';
let newImage = '';
let current = '';

describe.skipIf(!ready)('a Docker stack restore taken back, on the real engine', () => {
	beforeAll(async () => {
		base = mkdtempSync(join(tmpdir(), `${NAME}-`));
		const env = existsSync(PANEL_ENV) ? readFileSync(PANEL_ENV, 'utf8') : '';
		const key = /^APP_KEY=["']?([^"'\s]+)/m.exec(env)?.[1] ?? randomBytes(32).toString('base64');
		db = createDb(`${base}/panel.db`);
		runMigrations(db);
		Object.assign(state, { dataDir: base, appKey: key, db });
		if (!(await agent.call('restic.status', {})).installed)
			await agent.call('restic.install', {}, { timeoutMs: 600_000 });
		({ repo } = await connectRepo(
			{ kind: 'local', path: `${base}/repo`, password: randomBytes(12).toString('hex') },
			NAME,
			{ db }
		));
		setPlan(
			{
				...getPlan(db),
				enabled: false,
				includeData: true,
				includeApps: false,
				includeSites: false,
				includeDatabases: false,
				includeDocker: true
			},
			db
		);
		oldImage = build('old');
		newImage = build('new');
		docker('tag', oldImage, IMAGE);

		// 1. the stack as it is backed up: with a port, the data of the backup
		await createStack(STACK, compose(true));
		await run(stackJob(getStack(STACK), 'up'));
		docker('exec', container('worker'), 'sh', '-c', 'echo backup > /data/v');
		await run(
			runBackup('manual', {
				db,
				repoIds: [repo.id],
				docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === STACK)
			})
		);
		expect(lastRun('backup', db, repo.id)).toMatchObject({ status: 'ok' });
		const files = lastRun('files', db, repo.id)!;
		await run(restoreFiles(repo, files.snapshotId!, [], { db }));

		// 2. deployed again without the port, newer data; then the tag moves on to another image
		await updateStack(getStack(STACK), compose(false));
		await run(stackJob(getStack(STACK), 'up'));
		docker('exec', container('worker'), 'sh', '-c', 'echo current > /data/v');
		writeFileSync(`${getStack(STACK).dir}/.atc-old-images.yaml`, 'mine');
		current = readFileSync(`${getStack(STACK).dir}/compose.yaml`, 'utf8');
		expect(imageOf('web')).toBe(oldImage);
		expect(imageOf('worker')).toBe(oldImage);
		// one replica stopped by hand: it stays so when the restore is taken back, the other runs
		docker('stop', '-t', '1', container('worker', 2));
		docker('tag', newImage, IMAGE);
		// 3. the port the backup's containers want is taken
		docker(
			'run',
			'-d',
			'--name',
			`${NAME}-blocker`,
			'-p',
			`127.0.0.1:${PORT}:8080`,
			'busybox:1.36',
			'sleep',
			'3600'
		);
	}, 900_000);

	afterAll(() => {
		quietly(() => docker('rm', '-f', `${NAME}-blocker`));
		for (const c of docker('ps', '-aq', '--filter', `name=${NAME}`).split('\n'))
			if (c) quietly(() => docker('rm', '-f', c));
		for (const v of docker('volume', 'ls', '-q').split('\n'))
			if (v.includes(NAME)) quietly(() => docker('volume', 'rm', '-f', v));
		for (const s of [STACK, INCLUDED]) quietly(() => docker('network', 'rm', `${s}_default`));
		quietly(() => docker('rmi', '-f', IMAGE, TAG, `${NAME}-old`, `${NAME}-new`));
		if (base) rmSync(base, { recursive: true, force: true });
		quietly(() => db?.$client.close());
	});

	it('runs the old containers again with their own images and the newer data', async () => {
		const [opened] = listRestores(db);
		await expect(
			run(
				restoreItem(
					opened,
					{ kind: 'docker', id: sourceTag({ kind: 'stack', name: STACK }) },
					'test',
					{ db }
				)
			)
		).rejects.toThrow();
		// the restore went as far as the new containers, then took them back (before: an image built
		// here, its tag moved on, ended it before: at a registry that never had it)
		expect(lines).toContain('-- undo: old containers');
		expect(lines.some((l) => l.includes('port is already allocated'))).toBe(true);
		// the tag names the new image by now: the old containers did not take it, also the one
		// whose image came from an anchor
		for (const [service, n] of [
			['web', 1],
			['worker', 1],
			['worker', 2]
		] as const)
			expect(imageOf(service, n)).toBe(oldImage);
		expect(stateOf('web')).toBe('running');
		expect(stateOf('worker', 1)).toBe('running');
		// made again, not started
		expect(stateOf('worker', 2)).toBe('created');
		expect(data()).toBe('current');
		const dir = getStack(STACK).dir;
		expect(readFileSync(`${dir}/compose.yaml`, 'utf8')).toBe(current);
		expect(ownFiles(dir)).toEqual(['.atc-old-images.yaml']);
		expect(readFileSync(`${dir}/.atc-old-images.yaml`, 'utf8')).toBe('mine');
	}, 900_000);

	// regression: the image of a service from an `include`d file is not in the stack's own file, so
	// nothing was changed there, nothing was checked, and it started on the tag's new image
	it('leaves a running stack alone when an included service cannot be pinned', async () => {
		// an image of a registry: Docker's older image store gives one built here no digest, and
		// without a digest there is no pin
		docker('tag', 'busybox:1.36', TAG);
		const pulled = docker('inspect', '-f', '{{.Id}}', 'busybox:1.36');
		const runs = `    image: ${TAG}\n    command: sleep 3600\n    stop_grace_period: 1s\n`;
		const web = `services:\n  web:\n${runs}`;
		await createStack(INCLUDED, web);
		const { dir } = getStack(INCLUDED);
		writeFileSync(`${dir}/.atc-pin-check.yaml`, 'mine');
		writeFileSync(`${dir}/part.yaml`, `services:\n  part:\n${runs}`);
		await updateStack(getStack(INCLUDED), `include:\n  - part.yaml\n${web}`);
		await run(stackJob(getStack(INCLUDED), 'up'));
		await run(
			runBackup('manual', {
				db,
				repoIds: [repo.id],
				docker: async (d) => (await listDockerSources(d)).filter((s) => s.name === INCLUDED)
			})
		);
		await run(restoreFiles(repo, lastRun('files', db, repo.id)!.snapshotId!, [], { db }));
		const restore = () =>
			run(
				restoreItem(
					listRestores(db)[0],
					{ kind: 'docker', id: sourceTag({ kind: 'stack', name: INCLUDED }) },
					'test',
					{ db }
				)
			);
		const part = `${INCLUDED}-part-1`;
		const before = docker('inspect', '-f', '{{.Id}}', part);

		docker('tag', newImage, TAG);
		await expect(restore()).rejects.toThrow('part');
		// nothing was stopped for it
		expect(docker('inspect', '-f', '{{.Id}} {{.State.Status}}', part)).toBe(`${before} running`);

		// the tag names the image of the backup: that is what starts, so the restore goes through
		docker('tag', 'busybox:1.36', TAG);
		await restore();
		expect(docker('inspect', '-f', '{{.Id}}', part)).not.toBe(before);
		expect(docker('inspect', '-f', '{{.Image}} {{.State.Status}}', part)).toBe(`${pulled} running`);
		// regression: the check was written over a file of the user's of that name, then deleted
		expect(ownFiles(dir)).toEqual(['.atc-pin-check.yaml']);
		expect(readFileSync(`${dir}/.atc-pin-check.yaml`, 'utf8')).toBe('mine');
	}, 900_000);
});
