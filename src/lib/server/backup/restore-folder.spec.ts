// Folders added to the plan, put back out of an opened backup.
import {
	world,
	real,
	put,
	read,
	call,
	state,
	ROOT,
	db,
	saved,
	place,
	leftovers
} from './restore-item-testing.js';
import { mkdirSync, symlinkSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { getPlan, setPlan } from '#lib/server/backup/backup-plan.js';
import { follow } from '#lib/server/platform/jobs.js';
import { inWhole } from '#lib/restore.js';
import * as m from '#lib/paraglide/messages.js';
import { foldersLeft, folderBlocked, savedFolders } from './restore-folder.js';
import { restoreAll } from './restore-item.js';
import { run } from './restore-item-testing.js';

const actions: string[] = [];
/** A container that has `source` mounted, beside the calls of the server in a folder. */
const withMount = (source: string) => {
	world.containers = ['media'];
	state.call = async (op, params, opts) => {
		if (op === 'docker.container.inspect') {
			const d = (await call(op, params, opts)) as object;
			return { ...d, mounts: [{ type: 'bind', source, destination: '/data', rw: true }] };
		}
		if (op === 'docker.container.action')
			actions.push((params as { action: string }).action + (read('/srv/media/a.txt') ?? ''));
		return call(op, params, opts);
	};
};

// regression (analysis of 1.94.0): an added folder was saved every night, and no restore in the
// panel brought it back or said that it did not
describe('a folder added to the plan', () => {
	beforeEach(() => {
		actions.length = 0;
		setPlan(
			{ ...getPlan(saved), extraPaths: ['/srv/media/', '/srv/media/old', '/srv/apps/x'] },
			saved
		);
		put(`${ROOT}/srv/media/a.txt`, 'saved');
		put('/srv/media/a.txt', 'current');
		put('/srv/media/new.txt', 'not in the backup');
	});

	it('is an item of its own, unless it comes with something else', () => {
		expect(savedFolders({ db: saved })).toEqual(['/srv/media']);
		// without the apps in the plan nothing else brings that one
		setPlan({ ...getPlan(saved), includeApps: false }, saved);
		expect(savedFolders({ db: saved })).toEqual(['/srv/apps/x', '/srv/media']);
		expect(inWhole({ kind: 'folder' })).toBe(true);
	});

	it('takes the place of the current one', async () => {
		await place('folder', '/srv/media');
		expect(read('/srv/media/a.txt')).toBe('saved');
		expect(read('/srv/media/new.txt')).toBeNull();
		expect(leftovers('/srv/media')).toEqual([]);
		expect(listRuns(1, db)[0]).toMatchObject({ kind: 'place:folder:_2Fsrv_2Fmedia', status: 'ok' });
	});

	// review: the place was looked up once to be judged and once more to be used; a link turned in
	// between led root to the second one
	it('goes where it was judged to go, whatever the link leads to afterwards', async () => {
		put('/mnt/big/a.txt', 'current');
		put('/mnt/evil/a.txt', 'untouched');
		world.leads = { '/srv/media': '/mnt/big' };
		state.call = async (op, params, opts) => {
			const r = await call(op, params, opts);
			if (op === 'fs.realpath' && (params as { ways?: boolean }).ways)
				world.leads = { '/srv/media': '/mnt/evil' };
			return r;
		};
		await place('folder', '/srv/media');
		expect(read('/mnt/big/a.txt')).toBe('saved');
		expect(read('/mnt/evil/a.txt')).toBe('untouched');
	});

	// a container keeps the folder it was started with: it would go on in the one that was set aside
	it('stops the containers that use it until it is in its place', async () => {
		withMount('/srv/media');
		await place('folder', '/srv/media');
		expect(actions).toEqual(['stopcurrent', 'startsaved']);
	});

	// regression: Docker deletes one that was started with --rm when it stops
	it('leaves the folder alone while a container that would be deleted uses it', async () => {
		withMount('/srv/media');
		const before = state.call;
		state.call = async (op, params, opts) => {
			const r = await before(op, params, opts);
			return op === 'docker.container.inspect' ? { ...(r as object), autoRemove: true } : r;
		};
		await expect(place('folder', '/srv/media')).rejects.toThrow('--rm');
		expect(actions).toEqual([]);
		expect(read('/srv/media/a.txt')).toBe('current');
		expect(leftovers('/srv/media')).toEqual([]);
	});

	it('brings the old folder back, and the containers on it, when one does not start', async () => {
		withMount('/srv/media');
		world.fail = (op, params) =>
			op === 'docker.container.action' && (params as { action: string }).action === 'start';
		await expect(place('folder', '/srv/media')).rejects.toThrow();
		world.fail = null;
		expect(read('/srv/media/a.txt')).toBe('current');
		expect(read('/srv/media/new.txt')).toBe('not in the backup');
		expect(actions.at(-1)).toBe('restartcurrent');
		expect(leftovers('/srv/media')).toEqual([]);
	});

	it('is not replaced when it holds the system or only the link was saved', async () => {
		const at = (path: string) => folderBlocked({ root: ROOT }, path, { call } as never);
		expect(await at('/srv/media')).toBeNull();
		expect(await at('/srv/gone')).toBe(m.restore_error_no_data());
		put(`${ROOT}/srv/apps/x/file`, 'x');
		expect(await at('/srv')).toBe(m.restore_folder_system({ from: `${ROOT}/srv` }));
		mkdirSync(real(`${ROOT}/mnt`), { recursive: true });
		symlinkSync('/big/files', real(`${ROOT}/mnt/files`));
		expect(await at('/mnt/files')).toBe(m.restore_folder_link({ target: '/big/files' }));
		// review: root replaced whatever a link led to, also one the owner of the folder had made
		world.leads = { '/srv/media': '/etc/cron.d' };
		world.loose = ['/srv/media'];
		const from = `${ROOT}/srv/media`;
		expect(await at('/srv/media')).toBe(m.restore_folder_loose({ at: '/etc/cron.d', from }));
		world.loose = [];
		expect(await at('/srv/media')).toBe(m.restore_folder_system({ from }));
		world.leads = { '/srv/media': '/mnt/big' };
		expect(await at('/srv/media')).toBeNull();
		put(`${ROOT}/var/lib/docker/volumes/v/_data/f`, 'x');
		expect(await at('/var/lib/docker/volumes/v/_data')).toBe(
			m.restore_folder_volume({ from: `${ROOT}/var/lib/docker/volumes/v/_data` })
		);
	});

	it('is named by a stack that uses it, until it came back before it', async () => {
		const ctx = (folders: string[]) => ({
			archive: { db: saved } as never,
			a: { call } as never,
			folders: new Set(folders)
		});
		const mounts = [
			{ type: 'bind', source: '/srv/media/films' },
			{ type: 'volume', source: 'v' }
		];
		expect(await foldersLeft(ctx([]), mounts)).toEqual(['/srv/media']);
		expect(await foldersLeft(ctx(['/srv/media']), mounts)).toEqual([]);
		expect(await foldersLeft(ctx([]), [{ type: 'bind', source: '/srv/mediathek' }])).toEqual([]);
	});

	it('comes back with everything else', async () => {
		saved.$client.close();
		const items = [{ kind: 'folder' as const, id: '/srv/media', name: '/srv/media' }];
		await follow(restoreAll(run, items, 'admin', {}), () => undefined);
		expect(read('/srv/media/a.txt')).toBe('saved');
	});
});
