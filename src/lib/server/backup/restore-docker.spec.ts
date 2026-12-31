import { describe, expect, it } from 'vitest';
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';
import { dumpName, dumpStdin, type DockerSource } from './backup-docker.js';
import { assertNoMounts } from './restore-context.js';
import * as m from '#lib/paraglide/messages.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { ownContainer } from '#lib/server/backup/restore-docker.js';
import {
	dockerBlocked,
	missingData,
	overCrowded
} from '#lib/server/backup/restore-docker-check.js';

const snapshot = (tags: string[], paths: string[] = []): ResticSnapshot => ({
	id: tags.join(),
	shortId: 'x',
	time: '2026-12-26T00:00:00Z',
	hostname: 'h',
	paths,
	tags: ['docker', 'stack:shop', ...tags],
	summary: null
});
const source: DockerSource = {
	kind: 'stack',
	name: 'shop',
	volumes: [
		{ name: 'files', path: '/v/files' },
		{ name: 'pg', path: '/v/pg' }
	],
	databases: [
		{ service: 'db', containerName: 'shop-db-1', engine: 'postgres', volumes: ['pg'] },
		{
			service: 'old',
			containerName: 'shop-old-1',
			engine: 'mysql',
			volumes: [],
			folders: ['/srv/mysql']
		}
	]
};

// regression: a backup without the dump of a database was put back all the same, because the
// other files of the stack were there: the present database was replaced by an empty one
describe('what a backup lacks of a stack', () => {
	it('is nothing when each database has its dump or its files', () => {
		const files = snapshot([], ['/v/files', '/srv/mysql']);
		expect(missingData(source, [files, snapshot(['service:db'])])).toEqual([]);
		const all = snapshot([], ['/v/files', '/v/pg', '/srv/mysql']);
		expect(missingData(source, [all])).toEqual([]);
	});

	it('names a database with neither, whatever else is there', () => {
		const files = snapshot([], ['/v/files']);
		expect(missingData(source, [files])).toEqual(['pg', 'db', 'old']);
		expect(missingData(source, [files, snapshot(['service:db'])])).toEqual(['old']);
		expect(missingData(source, [snapshot(['service:db']), snapshot(['service:old'])])).toEqual([
			'files'
		]);
	});

	it('counts a database whose place is not known as lost only when no file could hold it', () => {
		const db = { ...source.databases[0], volumes: [] };
		expect(missingData({ ...source, volumes: [], databases: [db] }, [])).toEqual(['db']);
		const files = snapshot([], ['/v/files']);
		const one = { ...source, volumes: [source.volumes[0]], databases: [db] };
		expect(missingData(one, [files])).toEqual([]);
	});
});

// regression: several databases of one service had one name for all their dumps, and a restore loaded
// the same one into the first container it found
describe('several databases of one service', () => {
	const copy = (n: number) => ({
		...{ service: 'db', containerName: `shop-db-${n}`, engine: 'postgres' as const },
		volumes: [`${n}`.repeat(64)]
	});
	const two: DockerSource = { ...source, volumes: [], databases: [copy(1), copy(2)] };

	it('have dumps of their own, and one that lacks its own is named', () => {
		expect(two.databases.map((d) => dumpName(two, d))).toEqual(['shop-db-1', 'shop-db-2']);
		expect(dumpName(source, source.databases[0])).toBe('db');
		expect(dumpStdin(copy(2), 'shop-db-2').stdinFilename).toBe('docker/shop-db-2.sql');
		expect(missingData(two, [snapshot(['service:db'])])).toEqual(['shop-db-1', 'shop-db-2']);
		expect(missingData(two, [snapshot(['service:shop-db-1'])])).toEqual(['shop-db-2']);
		expect(
			missingData(two, [snapshot(['service:shop-db-1']), snapshot(['service:shop-db-2'])])
		).toEqual([]);
	});

	// regression: it was seen only when the present stack was down and its volumes set aside
	it('of a service scaled by hand are refused before anything is touched', () => {
		expect(overCrowded(two, new Map([['db', 1]]))).toBe('db');
		expect(overCrowded(two, new Map([['db', 2]]))).toBeNull();
		expect(overCrowded(two, undefined)).toBeNull();
	});

	it('says of an older backup that its dumps cannot be told apart', () => {
		const db = testDb();
		const old = [snapshot(['service:db'])];
		expect(dockerBlocked(two, old, [], db)).toBe(m.restore_error_dumps_alike({ service: 'db' }));
		expect(dockerBlocked(two, [], [], db)).toBe(
			m.restore_error_no_data_of({ names: 'shop-db-1, shop-db-2' })
		);
	});

	// its data is in a volume without a name, which no copy of the files holds
	it('is blocked without its dump also when other files of the stack are there', () => {
		const one = { ...source, volumes: [source.volumes[0]], databases: [copy(1)] };
		expect(missingData(one, [snapshot([], ['/v/files'])])).toEqual(['db']);
	});

	it('are loaded into the container each came from, or into none', () => {
		const c = (name: string, service: string) => ({
			name,
			labels: { 'com.docker.compose.service': service }
		});
		const list = [c('shop-db-1', 'db'), c('shop-db-2', 'db'), c('shop-web-1', 'web')];
		expect(ownContainer(list, copy(2), true)?.name).toBe('shop-db-2');
		expect(ownContainer(list, copy(3), true)).toBeUndefined();
		expect(ownContainer([c('shop-new', 'db')], copy(1), true)?.name).toBe('shop-new');
		expect(ownContainer(list, copy(3), false)?.name).toBe('shop-db-1');
		// regression: a copy added by hand is not made again; its dump went over the first one's data
		expect(ownContainer([list[0]], copy(2), true, false)).toBeUndefined();
	});
});

// regression: the disk of an app moved away with the old folder, and the restore ended as done
describe('a disk mounted inside a folder to be restored', () => {
	const table = () =>
		Promise.resolve(
			[
				'22 1 8:1 / / rw - ext4 /dev/sda1 rw',
				'40 22 8:2 / /apps/shop/shared/files rw - ext4 /dev/sdb1 rw'
			].join('\n')
		);
	it('ends the restore before anything changes', async () => {
		await expect(assertNoMounts(['/apps/shop'], table)).rejects.toThrow('/apps/shop/shared/files');
		await expect(assertNoMounts(['/apps/shop2', '/apps/shop/shared/x'], table)).resolves.toBe(
			undefined
		);
	});
	it('is looked for, not guessed, when the table cannot be read', async () => {
		const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
		await expect(assertNoMounts(['/apps/shop'], fail('EIO'))).rejects.toThrow('EIO');
		await expect(assertNoMounts(['/apps/shop'], fail('ENOENT'))).resolves.toBe(undefined);
	});
});
