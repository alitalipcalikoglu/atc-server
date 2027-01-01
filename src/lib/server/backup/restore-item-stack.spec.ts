// A Docker stack put back with its volumes and images.
import {
	OTHER_KEY,
	state,
	world,
	put,
	read,
	volumeDir,
	call,
	ROOT,
	db,
	saved,
	run,
	NOW,
	panelStartsAgain,
	ok,
	place
} from './restore-item-testing.js';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { endInterruptedRestore } from './restore-journal.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { stack, storeInstall, storeTemplate } from '#lib/server/db/schema.js';
import { follow } from '#lib/server/platform/jobs.js';
import { restoreItem } from './restore-item.js';
import { freshFolder, settledDown } from '#lib/server/backup/restore-docker.js';
import { getSetting, setSetting } from '#lib/server/settings.js';

describe('a stack', () => {
	const file = (root = '') => `${root}${state.root}/data/stacks/shop/compose.yaml`;
	beforeEach(() => {
		const row = { name: 'shop', dir: dirname(file()), createdAt: NOW, updatedAt: NOW };
		saved.insert(stack).values(row).run();
		const source = {
			kind: 'stack',
			name: 'shop',
			volumes: [{ name: 'shop_data', path: volumeDir('shop_data') }],
			databases: []
		};
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		put(file(ROOT), 'compose of the backup');
	});
	const current = () => {
		db.insert(stack)
			.values({ name: 'shop', dir: dirname(file()), createdAt: NOW, updatedAt: NOW })
			.run();
		put(file(), 'current compose');
		put(`${volumeDir('shop_data')}/file`, 'current data');
		Object.assign(world, { containers: ['shop-web-1'], volumes: ['shop_data'] });
	};

	// regression: on a server that never had a stack every one of them failed with
	// "/var/lib/atc-server/stacks: not found"; the stand-in made the folder on the way
	it('comes back with its volumes on a new server', async () => {
		expect(existsSync(dirname(dirname(file())))).toBe(false);
		await place('docker', 'stack:shop');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('volume of the backup');
		expect(read(`${volumeDir('shop_data')}/fresh`)).toBeNull();
		expect(read(file())).toBe('compose of the backup');
		expect(world.containers).toEqual(['shop-web-1']);
		expect(db.select().from(stack).all()).toHaveLength(1);
	});

	// regression: Compose makes the volumes of the services it starts and no others.
	// The data of any other was passed over, its last copy deleted, and the restore ended as done
	it('brings back a volume no service of it uses, with the label of the stack', async () => {
		current();
		world.volumes.push('shop_old');
		put(`${volumeDir('shop_old')}/file`, 'current old');
		const names = ['shop_data', 'shop_old'];
		const source = {
			kind: 'stack',
			name: 'shop',
			volumes: names.map((name) => ({ name, path: volumeDir(name) })),
			databases: []
		};
		setSetting('docker_sources_enc', encryptSecret(JSON.stringify([source]), OTHER_KEY), saved);
		await place('docker', 'stack:shop');
		for (const v of names) expect(read(`${volumeDir(v)}/file`)).toBe('volume of the backup');
		expect(world.made).toEqual([{ name: 'shop_old', stack: 'shop' }]);
	});

	it('leaves a volume the backup does not know as it is', async () => {
		current();
		world.volumes.push('shop_new');
		put(`${volumeDir('shop_new')}/file`, 'made after the backup');
		const lines = await place('docker', 'stack:shop');
		expect(read(`${volumeDir('shop_new')}/file`)).toBe('made after the backup');
		expect(lines).toContain('-- volume shop_new is not in the backup: left as it is');
	});

	// a store app restored as a bare stack could no longer be updated from its template
	it('comes back as a store app, with its own template and answers readable here', async () => {
		const tpl = { id: 'wiki', template: '{}', createdAt: NOW, updatedAt: NOW };
		saved.insert(storeTemplate).values(tpl).run();
		saved
			.insert(storeInstall)
			.values({
				stack: 'shop',
				source: 'custom',
				templateId: 'wiki',
				name: 'Wiki',
				color: '#123456',
				version: '1.0.0',
				valuesEnc: encryptSecret('{"A":"b"}', OTHER_KEY),
				// regression: the next start took back an update that was long over
				pendingUpdate: encryptSecret('{}', OTHER_KEY),
				siteId: 'gone',
				createdAt: NOW,
				updatedAt: NOW
			})
			.run();
		await place('docker', 'stack:shop');
		const row = db.select().from(storeInstall).get()!;
		expect(row).toMatchObject({
			stack: 'shop',
			templateId: 'wiki',
			siteId: null,
			pendingUpdate: null
		});
		expect(decryptSecret(row.valuesEnc)).toBe('{"A":"b"}');
		expect(
			db
				.select()
				.from(storeTemplate)
				.all()
				.map((t) => t.id)
		).toEqual(['wiki']);
	});

	// a restore created the stack from its tags: an image tag that moved on brought another version
	it('comes back with the images it ran, by digest; from its tags when the digest is gone', async () => {
		const pin = `nginx@sha256:${'b'.repeat(64)}`;
		const pinned = (images: Record<string, string>) =>
			setSetting(
				'docker_sources_enc',
				encryptSecret(
					JSON.stringify([
						{
							kind: 'stack',
							name: 'shop',
							volumes: [{ name: 'shop_data', path: volumeDir('shop_data') }],
							databases: [],
							images
						}
					]),
					OTHER_KEY
				),
				saved
			);
		pinned({ web: pin });
		const yaml = 'services:\n  web:\n    image: nginx:1 # web\n';
		put(file(ROOT), yaml);
		const lines = await place('docker', 'stack:shop');
		expect(read(file())).toBe(`services:\n  web:\n    image: ${pin}\n`);
		expect(lines).toContain(`-- images pinned: web ${pin}`);
	});

	describe('when the image of the backup cannot be had', () => {
		const pin = `nginx@sha256:${'c'.repeat(64)}`;
		const yaml = 'services:\n  web:\n    image: nginx:1\n';
		let answer = '';
		beforeEach(() => {
			setSetting(
				'docker_sources_enc',
				encryptSecret(
					JSON.stringify([
						{ kind: 'stack', name: 'shop', volumes: [], databases: [], images: { web: pin } }
					]),
					OTHER_KEY
				),
				saved
			);
			put(file(ROOT), yaml);
			state.call = (op, params, opts) => {
				if (op === 'docker.image.pull') return Promise.reject(new Error(answer));
				return call(op, params, opts);
			};
		});
		const lines: string[] = [];
		const restore = (newerImages: boolean) => {
			saved.$client.close();
			lines.length = 0;
			return follow(
				restoreItem(run, { kind: 'docker', id: 'stack:shop', newerImages }, 'admin', {
					runners: ok
				}),
				(l) => lines.push(l)
			);
		};

		// regression: it went on with whatever the tag pointed to, on any error
		it('ends before anything is stopped', async () => {
			answer = 'manifest unknown';
			await expect(restore(false)).rejects.toThrow(pin);
			expect(world.calls).not.toContain('docker.compose');
		});
		it('takes the image of the tag when that was allowed', async () => {
			answer = 'manifest unknown';
			await restore(true);
			expect(read(file())).toBe(yaml);
			expect(lines.some((l) => l.includes(pin))).toBe(true);
		});
		it('does not take it because the registry did not answer', async () => {
			answer = 'dial tcp: i/o timeout';
			await expect(restore(true)).rejects.toThrow('i/o timeout');
			expect(world.calls).not.toContain('docker.compose');
		});
		it('does not ask the registry for an image that is here', async () => {
			answer = 'dial tcp: i/o timeout';
			const failing = state.call;
			state.call = (op, params, opts) =>
				op === 'docker.images'
					? Promise.resolve({ images: [{ digests: [pin] }] })
					: failing(op, params, opts);
			await restore(false);
			expect(read(file())).toContain(pin);
		});
	});

	// regression: the old containers and the volumes set aside were only in the restore's memory: after
	// a cut the next start told the admin to look, and the stack stayed half restored
	it('brings the old containers and their data back at the next start after a cut', async () => {
		current();
		// the panel ends while the new containers start: the old volume waits set aside
		world.hang = (op, p) => op === 'docker.compose' && (p as { verb: string }).verb === 'up';
		void place('docker', 'stack:shop').catch(() => undefined);
		await vi.waitFor(() => expect(world.calls).toContain('docker.compose'));
		await vi.waitFor(() =>
			expect(getSetting('restore_journal', db)?.steps.map((s) => s.op)).toContain('compose-down')
		);
		await vi.waitFor(() =>
			expect(read(`${volumeDir('shop_data')}/file`)).toBe('volume of the backup')
		);
		world.hang = null;
		panelStartsAgain();
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back).toEqual({ failed: [], look: [] });
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
		expect(read(file())).toBe('current compose');
		expect(world.containers).toEqual(['shop-web-1']);
		expect(getSetting('restore_journal', db)).toBeUndefined();
	});

	// regression: a cut while two volumes went back left the old containers made and one volume still
	// waiting; the next start removed that volume first, which the engine refused while they used it
	it('brings the rest of the old data back after a cut in the middle of taking a restore back', async () => {
		current();
		world.volumes = ['shop_data', 'shop_logs'];
		world.inUse = ['shop_data', 'shop_logs'];
		put(`${volumeDir('shop_logs')}/file`, 'logs of the backup');
		const aside = '/var/lib/docker/atc-restore-1/before';
		put(`${aside}/shop_logs/file`, 'current logs');
		setSetting(
			'restore_journal',
			{
				item: 'docker',
				startedAt: NOW,
				steps: [
					{
						label: 'old containers',
						op: 'docker-back',
						name: 'shop',
						volumes: ['shop_data', 'shop_logs'],
						before: { shop_data: volumeDir('shop_data'), shop_logs: volumeDir('shop_logs') },
						// shop_data came back before the cut
						aside: { shop_data: `${aside}/shop_data`, shop_logs: `${aside}/shop_logs` },
						old: { kind: 'stack', name: 'shop', dir: dirname(file()) }
					}
				]
			},
			db
		);
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(read(`${volumeDir('shop_logs')}/file`)).toBe('current logs');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
	});

	it('brings the old data back when the new containers do not start', async () => {
		current();
		world.failUp = 1;
		await expect(place('docker', 'stack:shop')).rejects.toThrow('already allocated');
		expect(read(`${volumeDir('shop_data')}/file`)).toBe('current data');
		expect(read(file())).toBe('current compose');
		expect(world.containers).toEqual(['shop-web-1']);
	});

	it('never deletes the old data while it is nowhere else', async () => {
		current();
		// neither the new nor the old one starts, and the volume cannot be made again
		world.failUp = 1;
		let rollingBack = false;
		state.call = (op, params, opts) => {
			if (op === 'docker.compose' && rollingBack)
				return Promise.reject(new Error('docker is down'));
			const done = call(op, params, opts);
			if (op === 'docker.compose' && (params as { verb: string }).verb === 'up') rollingBack = true;
			return done;
		};
		// nothing of the old one comes back before the new containers are gone: all of it waits
		await expect(place('docker', 'stack:shop')).rejects.toThrow(
			'old containers: waits for new containers'
		);
		// and stays written down where the old data is, for the next start to bring back
		const step = getSetting('restore_journal', db)?.steps.find((s) => s.op === 'docker-back');
		expect(step?.done).toBeUndefined();
		const aside = (step as { aside: Record<string, string> }).aside;
		expect(read(`${aside.shop_data}/file`)).toBe('current data');
	});
});

// regression: any failure to look at a database's folder was taken for "not there"
it('ends before anything changes when the folder cannot be looked at', async () => {
	put('/srv/pg/data/PG_VERSION', '16');
	world.fail = (op, p) => op === 'fs.stat' && (p as { path: string }).path === '/srv/pg/data';
	const steps: string[] = [];
	const ctx = {
		a: { call } as AgentLike,
		undo: { add: (label: string) => Promise.resolve(void steps.push(label)) },
		emit: () => undefined
	};
	try {
		await expect(freshFolder(ctx as never, '/srv/pg/data', null)).rejects.toThrow('unavailable');
	} finally {
		world.fail = null;
	}
	expect(steps).toEqual([]);
	expect(read('/srv/pg/data/PG_VERSION')).toBe('16');
});

it('counts a helper that ended well as running, an unhealthy container not', () => {
	const c = (s: string, status: string) => ({ state: s, status });
	expect(settledDown([c('running', 'Up 3 seconds'), c('exited', 'Exited (0) 1 second ago')])).toBe(
		true
	);
	expect(settledDown([c('running', 'Up 3 seconds (health: starting)')])).toBe(false);
	expect(settledDown([c('exited', 'Exited (1) 1 second ago')])).toBe(false);
	expect(settledDown([])).toBe(false);
});
