// Replacing containers on the real engine: a PostgreSQL made the way versions before 1.33.1 did keeps
// its data through a settings change, a refused new container leaves the old one running, cleaning
// up Docker leaves the panel's databases alone, and an image is pulled by its digest.
// Everything it makes carries the `atc-swap-test` prefix and is removed at the end.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, quietly, SOCKET, type State, needs } from './lib.js';

const state = vi.hoisted((): State => ({
	dataDir: '',
	appKey: Buffer.alloc(32, 7).toString('base64'),
	db: null
}));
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

import { agent } from '#lib/server/agent/client.js';
import { answers, provisionDatabase } from '#lib/server/databases/containers.js';
import {
	createDatabase,
	databaseInput,
	getDatabase,
	secretsOf
} from '#lib/server/databases/rows.js';
import { updateDatabase } from '#lib/server/databases/changes.js';
import { createDb, runMigrations } from '#lib/server/db/index.js';
import { database } from '#lib/server/db/schema.js';
import { createContainer, recreateContainer } from '#lib/server/docker/docker.js';
import { follow } from '#lib/server/platform/jobs.js';

const ready = process.getuid?.() === 0 && existsSync(SOCKET);
needs(ready, `container-swap.real: skipped, it needs root and ${SOCKET}`);

const IMAGE = 'postgres:16-alpine';
const WEB = 'atc-swap-test-web';
/** Far from the range the panel gives out: that one may be in use on this server. */
const PORT = 39_418;
const silent = () => undefined;

describe.skipIf(!ready)('replacing containers on the real engine', () => {
	const volumes = new Set<string>();
	let hadImage = true;
	let id = '';
	const name = () => `atc-db-${id}`;
	const sql = (text: string) =>
		docker('exec', name(), 'psql', '-U', 'app', '-d', 'app', '-Atc', text);
	const mounted = () =>
		JSON.parse(docker('inspect', name(), '--format', '{{json .Mounts}}')) as {
			Name: string;
			Destination: string;
		}[];

	beforeAll(() => {
		state.dataDir = mkdtempSync(join(tmpdir(), 'atc-swap-'));
		state.db = createDb(join(state.dataDir, 'panel.db'));
		runMigrations(state.db);
		hadImage = docker('images', '-q', IMAGE) !== '';
	});
	afterAll(() => {
		quietly(() => docker('rm', '-f', WEB));
		if (id) quietly(() => docker('rm', '-f', name()));
		for (const v of volumes) quietly(() => docker('volume', 'rm', v));
		if (!hadImage) quietly(() => docker('rmi', IMAGE));
		rmSync(state.dataDir, { recursive: true, force: true });
	});

	it('keeps the data of a PostgreSQL 16 of an older panel', async () => {
		const row = createDatabase(
			databaseInput.parse({
				name: 'atc swap test',
				engine: 'postgres',
				dbName: 'app',
				dbUser: 'app',
				expose: false
			}),
			state.db!
		);
		id = row.id;
		volumes.add(row.volume);
		// a port to take away again: that is a change the container is replaced for
		state.db!.update(database).set({ image: IMAGE, port: PORT }).run();
		docker('pull', '-q', IMAGE);
		// the mount of versions before 1.33.1: one folder above the data
		docker(
			...['run', '-d', '--name', name(), '--label', `atc.database=${id}`],
			...['--label', 'atc.managed=true', '--label', 'atc.engine=postgres'],
			...['-e', `POSTGRES_PASSWORD=${secretsOf(row).password}`],
			...['-e', 'POSTGRES_USER=app', '-e', 'POSTGRES_DB=app'],
			...['--health-cmd', 'pg_isready -U app', '--health-interval', '1s'],
			...['-v', `${row.volume}:/var/lib/postgresql`, IMAGE]
		);
		const unnamed = mounted().find((x) => x.Destination === '/var/lib/postgresql/data')!.Name;
		volumes.add(unnamed);
		expect(await answers(row, agent)).toBe(true);
		await expect.poll(() => sql('select 1'), { timeout: 30_000 }).toBe('1');
		sql("create table t as select 'kept' as v");

		const current = () => getDatabase(id, state.db!)!;
		await follow(updateDatabase(current(), { name: 'atc swap test', expose: false }), silent);
		expect(await answers(current(), agent)).toBe(true);
		expect(sql('select v from t')).toBe('kept');
		expect(current().volume).toBe(unnamed);
		// and again, from the volume that is now the database's own
		state.db!.update(database).set({ port: PORT }).run();
		await follow(updateDatabase(current(), { name: 'atc swap test', expose: false }), silent);
		expect(await answers(current(), agent)).toBe(true);
		expect(sql('select v from t')).toBe('kept');
		expect(mounted()).toHaveLength(1);
	});

	it('puts a new PostgreSQL 16 on its own volume, where it survives', async () => {
		docker('rm', '-f', name());
		docker('volume', 'create', 'atc-swap-test-data');
		volumes.add('atc-swap-test-data');
		state.db!.update(database).set({ volume: 'atc-swap-test-data', port: PORT }).run();
		const row = () => getDatabase(id, state.db!)!;
		await follow(provisionDatabase(row()), silent);
		expect(mounted()).toMatchObject([
			{ Name: 'atc-swap-test-data', Destination: '/var/lib/postgresql/data' }
		]);
		sql("create table t as select 'mine' as v");
		await follow(updateDatabase(row(), { name: 'atc swap test', expose: false }), silent);
		expect(await answers(row(), agent)).toBe(true);
		expect(sql('select v from t')).toBe('mine');
	});

	it('refuses to start another major version on the data', async () => {
		const before = docker('inspect', name(), '--format', '{{.Id}}');
		state.db!.update(database).set({ image: 'postgres:18', port: PORT }).run();
		docker('pull', '-q', 'postgres:18');
		const row = getDatabase(id, state.db!)!;
		await expect(
			follow(updateDatabase(row, { name: 'atc swap test', expose: false }), silent)
		).rejects.toThrow(/16.*18|18.*16/);
		expect(docker('inspect', name(), '--format', '{{.Id}}')).toBe(before);
		expect(sql('select v from t')).toBe('mine');
		state.db!.update(database).set({ image: IMAGE }).run();
	});

	it('runs the old container again when the new one is refused', async () => {
		const spec = {
			name: WEB,
			image: IMAGE,
			// ends when told to: `sleep` alone is waited for until it is killed
			cmd: ['sh', '-c', 'trap "exit 0" TERM; sleep 600 & wait'],
			env: {},
			ports: [],
			volumes: [],
			restartPolicy: 'no' as const,
			networks: ['atc'],
			memoryBytes: 0,
			nanoCpus: 0
		};
		await follow(createContainer(spec), silent);
		const before = docker('inspect', WEB, '--format', '{{.Id}}');
		await expect(
			follow(
				recreateContainer({ id: WEB, name: WEB }, { ...spec, cmd: ['/no/such/program'] }),
				silent
			)
		).rejects.toThrow();
		expect(docker('inspect', WEB, '--format', '{{.Id}} {{.State.Running}}')).toBe(`${before} true`);
		await follow(recreateContainer({ id: WEB, name: WEB }, { ...spec, env: { A: '1' } }), silent);
		expect(docker('inspect', WEB, '--format', '{{.Id}}')).not.toBe(before);
		expect(docker('ps', '-a', '--format', '{{.Names}}')).not.toContain('-atc-old-');
	});

	it('pulls an image by its digest, and says when the registry does not have it', async () => {
		const [digest] = JSON.parse(
			docker('image', 'inspect', IMAGE, '--format', '{{json .RepoDigests}}')
		) as string[];
		const pull = (image: string) =>
			agent.call('docker.image.pull', { image }, { timeoutMs: 10 * 60_000 });
		expect((await pull(digest)).ok).toBe(true);
		await expect(pull(`postgres@sha256:${'0'.repeat(64)}`)).rejects.toThrow(
			/manifest unknown|not found/i
		);
	});
});
