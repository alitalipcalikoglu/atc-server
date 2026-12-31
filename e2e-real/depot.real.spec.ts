// The backup service for real: the file the panel writes, judged and started by the agent, the
// folders on the disk the owner chose, and restic of this server as the servers that send backups.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { watchServices } from '#lib/server/docker/stack-watch.js';
import {
	dataVolume,
	depotCompose,
	depotEnv,
	isKeeper,
	servicesOf
} from '#lib/server/depot/files.js';
import { DEPOT_STACK, depotFolder } from '#lib/shared/depot-stack.js';
import { docker, needs, quietly, runOp } from './lib.js';
import '../agent/src/ops/all.js';

const RESTIC = process.env.RESTIC_BIN ?? '/opt/atc-server/bin/restic';
/** The name of the stack is part of the file: a server with a backup service of its own is left alone. */
const free = () => {
	try {
		return docker('volume', 'ls', '-q', '-f', `name=${DEPOT_STACK}_`) === '';
	} catch {
		return false;
	}
};
const ready = existsSync(RESTIC) && process.getuid?.() === 0 && free();
needs(ready, `depot.real: skipped, it needs root, Docker, ${RESTIC} and no backup service`);

const MB = 1024 * 1024;
const clients = [
	{ user: 'ofis', keepDays: 30, maxBytes: 4 * MB, secret: 'secret-1', password: 'password-1' },
	{ user: 'web', keepDays: 30, maxBytes: null, secret: 'secret-2', password: 'password-2' }
];
let dir = '';
let disk = '';
let base = '';
const project = () => ({ project: DEPOT_STACK, dir: `${dir}/stack`, file: 'compose.yaml' });
type Account = { user: string; secret: string; password: string };
const envOf = (c: Account, at: string) => ({
	...process.env,
	RESTIC_REPOSITORY: `rest:${base}/${at}/`,
	RESTIC_REST_USERNAME: c.user,
	RESTIC_REST_PASSWORD: c.secret,
	RESTIC_PASSWORD: c.password,
	RESTIC_CACHE_DIR: `${dir}/cache-${c.user}`
});
const restic = (c: Account, at: string, args: string[]) =>
	execFileSync(RESTIC, args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: envOf(c, at)
	});

/** As the panel does: a stop takes the volumes away, the folders they are stay. */
async function start(): Promise<void> {
	for (const { user } of clients)
		await runOp('docker.volume.create', {
			name: dataVolume(user),
			stack: DEPOT_STACK,
			folder: depotFolder(disk, user)
		});
	await runOp('docker.compose', { ...project(), verb: 'up', removeVolumes: false });
	// as the panel judges a start: the gateway is well, whatever a keeper says of the disk
	const said: string[] = [];
	await watchServices(
		{ ...project() },
		(l) => said.push(l),
		{ call: runOp } as unknown as AgentLike,
		isKeeper
	);
	expect(said.filter((l) => l.includes('health check'))).toEqual([]);
	const id = docker('ps', '-q', '-f', `name=${DEPOT_STACK}-gateway`);
	const ip = docker(
		'inspect',
		'-f',
		'{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
		id
	);
	base = `http://${ip}:8000`;
	for (const c of clients)
		await vi.waitFor(
			async () => {
				const url = `${base}/${c.user}/config`;
				const authorization = `Basic ${Buffer.from(`${c.user}:${c.secret}`).toString('base64')}`;
				const r = await fetch(url, { method: 'HEAD', headers: { authorization } });
				expect([200, 404]).toContain(r.status);
			},
			{ timeout: 60_000, interval: 500 }
		);
}

describe.skipIf(!ready)('the backup service', () => {
	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), 'atc-real-test-service-'));
		disk = `${dir}/disk`;
		for (const d of ['stack', 'disk', 'small', 'large']) mkdirSync(`${dir}/${d}`);
		writeFileSync(`${dir}/small/file`, 'saved');
		writeFileSync(`${dir}/large/file`, Buffer.from(crypto.getRandomValues(new Uint8Array(65_536))));
		writeFileSync(`${dir}/stack/compose.yaml`, depotCompose(clients, 'Europe/Istanbul'));
		writeFileSync(`${dir}/stack/.env`, depotEnv(clients), { mode: 0o600 });
		await start();
	}, 300_000);
	afterAll(async () => {
		await runOp('docker.compose', { ...project(), verb: 'down', removeVolumes: true }).catch(
			() => undefined
		);
		for (const { user } of clients) quietly(() => docker('volume', 'rm', dataVolume(user)));
		rmSync(dir, { recursive: true, force: true });
	}, 120_000);

	it('writes the backup of each server into its own folder on the chosen disk', () => {
		for (const c of clients) {
			restic(c, c.user, ['init']);
			restic(c, c.user, ['backup', `${dir}/small`]);
			expect(existsSync(`${disk}/atc-depot/${c.user}/${c.user}/config`)).toBe(true);
			restic(c, c.user, ['restore', 'latest', '--target', `${dir}/out-${c.user}`]);
			expect(existsSync(`${dir}/out-${c.user}${dir}/small/file`)).toBe(true);
		}
	}, 120_000);

	it('shows no server the folder of another, and lets none delete', () => {
		const [office, web] = clients;
		expect(() => restic({ ...office, password: web.password }, 'web', ['snapshots'])).toThrow(
			/401/
		);
		expect(() => restic(office, 'ofis', ['forget', 'latest', '--prune'])).toThrow(/403/);
		expect(restic(office, 'ofis', ['snapshots'])).toContain('1 snapshots');
	}, 60_000);

	it('refuses what goes past the limit of one server, and takes it from the other', () => {
		const big = Buffer.alloc(8 * MB);
		for (let i = 0; i < big.length; i += 65_536)
			big.set(crypto.getRandomValues(new Uint8Array(65_536)), i);
		writeFileSync(`${dir}/large/file`, big);
		const [office, web] = clients;
		expect(() => restic(office, 'ofis', ['backup', `${dir}/large`])).toThrow(/507/);
		expect(restic(web, 'web', ['backup', `${dir}/large`])).toContain('saved');
	}, 120_000);

	it('knows no other address, and looks for none outside', async () => {
		const status = async (path: string) => (await fetch(`${base}${path}`)).status;
		expect(await status('/healthz')).toBe(200);
		expect(await status('/')).toBe(404);
		expect(await status('/ofis.evil/config')).toBe(404);
		expect(await status('/nobody/config')).toBe(502);
	}, 60_000);

	it('lets a backup go on through a new start of its server', async () => {
		const [, web] = clients;
		const big = Buffer.alloc(24 * MB);
		for (let i = 0; i < big.length; i += 65_536)
			big.set(crypto.getRandomValues(new Uint8Array(65_536)), i);
		writeFileSync(`${dir}/large/slow`, big);
		const running = spawn(RESTIC, ['backup', '--limit-upload', '2048', `${dir}/large/slow`], {
			env: envOf(web, 'web')
		});
		const ended = new Promise<number | null>((done) => running.on('close', done));
		await new Promise((done) => setTimeout(done, 4000));
		docker('restart', '-t', '5', `${DEPOT_STACK}-web-server-1`);
		expect(await ended).toBe(0);
		expect(restic(web, 'web', ['check'])).toContain('no errors');
	}, 180_000);

	it('tells how much each has here and when its last backup came', async () => {
		const { bytes } = await runOp('fs.du', { path: `${disk}/atc-depot/web`, files: false });
		expect(bytes).toBeGreaterThan(8 * MB);
		const { entries } = await runOp('fs.list', {
			path: `${disk}/atc-depot/web/web/snapshots`,
			hidden: true,
			sort: 'mtime',
			order: 'desc',
			limit: 1
		});
		expect(Date.now() - Date.parse(entries[0].mtime)).toBeLessThan(5 * 60_000);
	}, 60_000);

	it('keeps the backups when it is taken down and started again', async () => {
		await runOp('docker.compose', { ...project(), verb: 'down', removeVolumes: true });
		await start();
		expect(restic(clients[1], 'web', ['snapshots'])).toContain('3 snapshots');
	}, 180_000);

	// regression: whose containers these are is read from their labels; the names change when a start is cut
	it('marks the containers of each server with its service', async () => {
		const { containers } = await runOp('docker.containers', { all: true, managed: false });
		const services = containers
			.filter((c) => c.composeProject === DEPOT_STACK)
			.map((c) => c.labels['com.docker.compose.service']);
		expect(services).toEqual(expect.arrayContaining(clients.flatMap((c) => servicesOf(c.user))));
	});

	it('makes no folder where the disk is missing, and none behind a link', async () => {
		const create = (folder: string) =>
			runOp('docker.volume.create', { name: 'atc-depot_none-data', stack: DEPOT_STACK, folder });
		await expect(create(depotFolder(`${dir}/gone`, 'none'))).rejects.toMatchObject({
			code: 'not_found'
		});
		expect(existsSync(`${dir}/gone`)).toBe(false);
		symlinkSync('/etc', `${dir}/link`);
		await expect(create(depotFolder(`${dir}/link`, 'none'))).rejects.toMatchObject({
			code: 'forbidden'
		});
		await expect(create('/etc/none')).rejects.toThrow();
	}, 60_000);
});
