// What of the server is in no backup.
import { describe, expect, it } from 'vitest';
import { acceptGap, closeGap, findGaps, leftOut, type GapFacts } from './backup-gaps.js';
import { getPlan, DEFAULT_PLAN } from '#lib/server/backup/backup-plan.js';
import type { DockerSource } from './backup-docker.js';
import { gapWarns } from '#lib/backups.js';
import { testDb } from '#lib/server/db/db-testing.js';
import { parseMounts } from '#lib/shared/node/disk-ask.js';

const mounts = (...lines: string[]) =>
	parseMounts(['25 1 8:2 / / rw - ext4 /dev/sda2 rw', ...lines].join('\n'));
const mount = (id: string, point: string, type = 'ext4') =>
	`99 25 ${id} / ${point} rw - ${type} /dev/x rw`;
const stack = (name: string, more: Partial<DockerSource> = {}): DockerSource => ({
	kind: 'stack',
	name,
	volumes: [],
	databases: [],
	...more
});
const facts = (more: Partial<GapFacts> = {}): GapFacts => ({
	plan: DEFAULT_PLAN,
	selection: { paths: ['/srv/apps', '/srv/sites'], exclude: ['**/node_modules'] },
	linked: [],
	mounts: mounts(),
	sources: [],
	containers: [],
	volumes: [],
	nameless: new Set(),
	folders: [],
	off: [],
	...more
});
const ids = (f: GapFacts) => findGaps(f).map((g) => g.id);
const uses = (name: string, project: string | null, own: boolean, ...sources: string[]) => ({
	name,
	project,
	own,
	mounts: sources.map((source) => ({
		destination: '/data',
		type: source.startsWith('/') ? 'bind' : 'volume',
		source
	}))
});

describe('what is in no backup', () => {
	// regression: a disk mounted inside an app was left out by restic and the backup was called good
	it('names a disk mounted inside a saved folder, until it is saved itself', () => {
		const table = mounts(mount('8:17', '/srv/apps/shop/uploads'));
		const [gap] = findGaps(facts({ mounts: table }));
		expect(gap).toMatchObject({ kind: 'disk', name: '/srv/apps/shop/uploads' });
		expect(gapWarns(gap)).toBe(true);
		const selection = { paths: ['/srv/apps', '/srv/apps/shop/uploads'], exclude: [] };
		expect(ids(facts({ mounts: table, selection }))).toEqual([]);
	});

	it('leaves out what has no files, what is the same disk again and what the plan excludes', () => {
		const table = mounts(
			mount('0:50', '/srv/apps/shop/tmp', 'tmpfs'),
			mount('8:2', '/srv/apps/shop/shared'),
			mount('8:33', '/srv/apps/shop/node_modules')
		);
		expect(ids(facts({ mounts: table }))).toEqual([]);
		// the parts of a btrfs have one number in the table and are different disks to restic
		expect(ids(facts({ mounts: mounts(mount('8:2', '/srv/apps/x', 'btrfs')) }))).toEqual([
			'disk:/srv/apps/x'
		]);
	});

	// regression: only the volumes of a stack were saved, its folders elsewhere were not told of
	it('names the folders a stack uses outside of what is saved', () => {
		const f = facts({
			sources: [
				stack('media', {
					databases: [
						{
							service: 'db',
							containerName: 'media-db-1',
							engine: 'postgres',
							volumes: [],
							folders: ['/data/pg']
						}
					]
				})
			],
			containers: [
				uses('media-web-1', 'media', true, '/data/films', '/srv/apps/x', '/etc/localtime'),
				uses('media-web-2', 'media', true, '/data/films', '/var/run/docker.sock'),
				uses('media-db-1', 'media', true, '/data/pg')
			]
		});
		expect(findGaps(f)).toMatchObject([
			{ id: 'bind:/data/films', owners: ['media'], paths: ['/data/films'] }
		]);
	});

	it('names what was set up next to the panel, with its volumes and folders', () => {
		const f = facts({
			containers: [
				uses('old-db', 'legacy', false, 'legacy_db', '/opt/legacy'),
				uses('old-web', 'legacy', false, '/opt/legacy'),
				uses('bare', null, false, '/etc/hosts'),
				uses('atc-db', null, true, 'managed')
			],
			volumes: [
				{ name: 'legacy_db', path: '/var/lib/docker/volumes/legacy_db/_data' },
				{ name: 'managed', path: '/var/lib/docker/volumes/managed/_data' },
				{ name: 'forgotten', path: '/var/lib/docker/volumes/forgotten/_data' },
				{ name: 'a'.repeat(64), path: `/var/lib/docker/volumes/${'a'.repeat(64)}/_data` }
			],
			folders: ['/opt/legacy', '/home/ali', '/srv/apps', '/srv', '/srv/site-builds', '/etc/x']
		});
		const gaps = findGaps(f);
		expect(gaps.map((g) => g.id)).toEqual([
			'container:legacy',
			'volume:forgotten',
			'folder:/home/ali'
		]);
		expect(gaps[0].paths).toEqual(['/opt/legacy', '/var/lib/docker/volumes/legacy_db/_data']);
		expect(gaps.some(gapWarns)).toBe(false);
	});

	// regression: a folder below that could not be read failed every backup of the server
	it('warns of a volume that was not looked through, until that is accepted', () => {
		const volume = { name: 'media_data', path: '/v/media_data' };
		const f = facts({ sources: [stack('media', { volumes: [volume], unseen: [volume.path] })] });
		const [gap] = findGaps(f);
		expect(gap).toMatchObject({ id: 'unseen:/v/media_data', owners: ['media'], paths: [] });
		expect(gapWarns(gap)).toBe(true);
		const plan = { ...f.plan, accepted: [gap.id] };
		expect(findGaps({ ...f, plan }).some(gapWarns)).toBe(false);
	});

	// regression: data in a volume without a name was in no backup, and no page said so
	it('names data in a volume without a name by its container, unless it is dumped', () => {
		const [data, dumped, empty] = ['a', 'b', 'c'].map((x) => x.repeat(64));
		const f = facts({
			sources: [
				stack('media', {
					databases: [
						{ service: 'db', containerName: 'media-db-1', engine: 'postgres', volumes: [dumped] }
					]
				})
			],
			containers: [
				uses('media-web-1', 'media', true, data, empty),
				uses('media-db-1', 'media', true, dumped)
			],
			volumes: [data, dumped, empty].map((name) => ({ name, path: `/var/lib/docker/${name}` })),
			nameless: new Set([data, dumped])
		});
		const gaps = findGaps(f);
		expect(gaps).toMatchObject([
			{ kind: 'nameless', id: 'nameless:media-web-1:/data', owners: ['media'], paths: [] }
		]);
		expect(gaps.every(gapWarns)).toBe(true);
	});

	it('names a switched-off part only when there is something in it', () => {
		const off = [
			{ flag: 'includeApps', names: ['shop'] },
			{ flag: 'includeSites', names: [] }
		];
		expect(findGaps(facts({ off }))).toMatchObject([{ id: 'off:includeApps', owners: ['shop'] }]);
	});

	it('goes into the plan, or is accepted and warns no more', () => {
		const db = testDb();
		const table = mounts(mount('8:17', '/srv/apps/shop/uploads'));
		const [gap] = findGaps(facts({ mounts: table }));
		acceptGap(gap.id, true, db);
		const [accepted] = findGaps(facts({ plan: getPlan(db), mounts: table }));
		expect([accepted.accepted, gapWarns(accepted)]).toEqual([true, false]);
		closeGap(gap, db);
		closeGap(gap, db);
		expect(getPlan(db)).toMatchObject({ accepted: [], extraPaths: ['/srv/apps/shop/uploads'] });
		closeGap({ ...gap, id: 'off:includeApps', kind: 'off', name: 'includeApps' }, db);
		expect(getPlan(db).includeApps).toBe(true);
	});
});

describe('the patterns of restic', () => {
	it.each([
		['/srv/a/node_modules/x', ['**/node_modules'], true],
		['/srv/a/x.log', ['*.log'], true],
		['/srv/a/b/x', ['/srv/*/b'], true],
		['/srv/a/b/c/x', ['/srv/*/c'], false],
		['/srv/a/releases/2/x', ['/srv/*/releases/*', '!/srv/a/releases/2'], false],
		['/srv/a.b', ['/srv/aXb'], false]
	])('%s under %j: %s', (path, patterns, out) => {
		expect(leftOut(path, patterns)).toBe(out);
	});
});
