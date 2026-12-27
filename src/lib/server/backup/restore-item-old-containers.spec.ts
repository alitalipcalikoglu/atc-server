// Old containers made again with the images they ran.
import * as m from '#lib/paraglide/messages.js';
import { state, world, put, read, call, db, NOW } from './restore-item-testing.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentLike } from '#lib/server/agent/client.js';
import { endInterruptedRestore } from './restore-journal.js';
import { journalDefinition } from '#lib/server/backup/restore-docker.js';
import { localImage } from '#lib/server/backup/restore-images.js';
import { oldImagesFile } from '#lib/server/backup/restore-docker-steps.js';
import { setSetting } from '#lib/server/settings.js';

// regression: the old container's variables (passwords, keys) were written into the journal as they
// were, and it was made again from its tag: another image, or none with the registry away
it('makes an old container again with its own image and variables, encrypted in the journal', async () => {
	const created: { image: string; env: Record<string, string> }[] = [];
	world.seen = (op, p) => {
		if (op === 'docker.container.create') created.push(p as (typeof created)[number]);
	};
	const old = journalDefinition({
		kind: 'container',
		name: 'web',
		imageId: 'sha256:abc',
		spec: {
			name: 'web',
			image: 'nginx:1',
			env: { PASSWORD: 's3cret' },
			ports: [],
			volumes: [],
			restartPolicy: 'unless-stopped',
			networks: [],
			memoryBytes: 0,
			nanoCpus: 0
		}
	});
	expect(JSON.stringify(old)).not.toContain('s3cret');
	setSetting(
		'restore_journal',
		{
			item: 'docker',
			startedAt: NOW,
			steps: [
				{
					label: 'old containers',
					op: 'docker-back',
					name: 'web',
					volumes: [],
					before: {},
					aside: {},
					old
				}
			]
		},
		db
	);
	try {
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
	} finally {
		world.seen = null;
	}
	expect(created).toMatchObject([{ image: 'sha256:abc', env: { PASSWORD: 's3cret' } }]);
	expect(world.calls).not.toContain('docker.image.pull');
});

describe('old containers made again', () => {
	const DIGEST = `nginx@sha256:${'d'.repeat(64)}`;
	const web = (extra: { imageId?: string; imageRef?: string }) =>
		journalDefinition({
			kind: 'container',
			name: 'web',
			...extra,
			spec: {
				name: 'web',
				image: 'nginx:1',
				env: {},
				ports: [],
				volumes: [],
				restartPolicy: 'unless-stopped',
				networks: [],
				memoryBytes: 0,
				nanoCpus: 0
			}
		});
	const journal = (old: unknown) =>
		setSetting(
			'restore_journal',
			{
				item: 'docker',
				startedAt: NOW,
				steps: [
					{
						label: 'old containers',
						op: 'docker-back',
						name: 'web',
						volumes: [],
						before: {},
						aside: {},
						old
					}
				]
			} as never,
			db
		);
	const seen = (fn: (op: string, p: unknown) => void) => (world.seen = fn);
	afterEach(() => void (world.seen = null));

	// regression: the state was kept per service, so replicas could not be told apart; and after a cut in
	// the middle of making them, the ones not made yet were never made
	it('starts again only the replicas that were running, after making the missing ones', async () => {
		const started: string[] = [];
		const verbs: string[] = [];
		seen((op, p) => {
			const c = p as { id?: string; action?: string; verb?: string };
			if (op === 'docker.container.action' && c.action === 'start') started.push(c.id ?? '');
			if (op === 'docker.compose' && c.verb !== 'config') verbs.push(c.verb ?? '');
		});
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n`);
		// cut after the second replica was made, before the first
		Object.assign(world, { containers: ['shop-web-2'], stopped: ['shop-web-2'] });
		journal({ kind: 'stack', name: 'shop', dir, runningContainers: ['shop-web-1'] });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(verbs).toEqual(['create']);
		expect(world.containers.sort()).toEqual(['shop-web-1', 'shop-web-2']);
		expect(started).toEqual(['shop-web-1']);
		expect(world.stopped).toEqual(['shop-web-2']);
	});

	// regression: a way of writing a service the line reader does not know left it on its tag; compose's
	// own reading of the pinned file is the check, and nothing is made when it disagrees
	it('makes nothing of a pinned file compose would read with another image', async () => {
		const dir = '/srv/stacks/shop';
		const pin = `shop@sha256:${'3'.repeat(64)}`;
		world.images = [{ id: '3'.repeat(12), tags: [], digests: [pin], size: 1, created: NOW }];
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: shop:3\n`);
		const made: string[] = [];
		state.call = (op, params, opts) => {
			const c = params as { verb?: string };
			if (op === 'docker.compose' && c.verb === 'config')
				return Promise.resolve({
					ok: true,
					output: JSON.stringify({ services: { web: { image: 'shop:3' } } })
				});
			if (op === 'docker.compose' && c.verb !== 'down') made.push(c.verb ?? '');
			return call(op, params, opts);
		};
		try {
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			const failed = (await endInterruptedRestore({ db, agent: { call: state.call } as AgentLike }))
				?.failed;
			expect(failed?.join(' ')).toContain(
				m.restore_error_unpinned({ name: 'shop', services: 'web' })
			);
			expect(made).toEqual([]);
		} finally {
			world.images = [];
		}
	});

	// regression: a stack stopped on purpose, or a container stopped by hand, was started by a restore
	// that was taken back; only what ran before starts again
	it('starts again only the services and containers that were running', async () => {
		const started: string[] = [];
		const ups: string[] = [];
		seen((op, p) => {
			const c = p as { id?: string; action?: string; verb?: string };
			if (op === 'docker.container.action' && c.action === 'start') started.push(c.id ?? '');
			if (op === 'docker.compose' && c.verb === 'up') ups.push('up');
		});
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n  db:\n    image: pg:1\n`);
		Object.assign(world, {
			containers: ['shop-web-1', 'shop-db-1'],
			services: { 'shop-db-1': 'db' },
			stopped: ['shop-web-1', 'shop-db-1']
		});
		const stack = (running?: string[]) => ({ kind: 'stack', name: 'shop', dir, running });
		const back = () => endInterruptedRestore({ db, agent: { call } as AgentLike });

		journal(stack(['db']));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([['shop-db-1'], []]);

		started.length = 0;
		journal(stack([]));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([[], []]);

		// all of them ran: up, which starts them in the order of their dependencies
		journal(stack(['web', 'db']));
		expect((await back())?.failed).toEqual([]);
		expect([started, ups]).toEqual([[], ['up']]);

		// a journal of an earlier version knows nothing of it: everything, as then
		ups.length = 0;
		journal(stack(undefined));
		await back();
		expect(ups).toEqual(['up']);

		world.containers = ['web'];
		journal({ ...web({ imageId: 'sha256:web' }), running: false });
		expect((await back())?.failed).toEqual([]);
		journal({ ...web({ imageId: 'sha256:web' }), running: true });
		expect((await back())?.failed).toEqual([]);
		expect(started).toEqual(['web']);
	});

	// regression: an old image gone from the server was replaced by today's image of its tag
	it('brings the very image by digest when its id is gone here', async () => {
		const created: string[] = [];
		const pulled: string[] = [];
		seen((op, p) => {
			const image = (p as { image?: string }).image ?? '';
			if (op === 'docker.container.create') {
				if (image === 'sha256:gone') throw new Error('No such image: sha256:gone');
				created.push(image);
			}
			if (op === 'docker.image.pull') pulled.push(image);
		});
		journal(web({ imageId: 'sha256:gone', imageRef: DIGEST }));
		expect(await endInterruptedRestore({ db, agent: { call } as AgentLike })).toEqual({
			failed: [],
			look: []
		});
		expect(pulled).toEqual([DIGEST]);
		expect(created).toEqual([DIGEST]);
	});
	it('starts no other version when neither the id nor a digest is left', async () => {
		const created: string[] = [];
		seen((op, p) => {
			const image = (p as { image?: string }).image ?? '';
			if (op === 'docker.container.create') {
				if (image === 'sha256:gone') throw new Error('No such image: sha256:gone');
				created.push(image);
			}
		});
		journal(web({ imageId: 'sha256:gone' }));
		const back = await endInterruptedRestore({ db, agent: { call } as AgentLike });
		expect(back?.failed.join(' ')).toContain(
			m.restore_error_old_image({ name: 'web', image: 'sha256:gone' })
		);
		expect(created).toEqual([]);
		expect(world.calls).not.toContain('docker.image.pull');
	});
	// regression: the services of an old stack came back with whatever their tags named by then
	// regression: the stack was made from a pinned file put back right after, then `up` from its own
	// file saw another config and made the containers again from the tag; a cut in between left the
	// pinned file in place of the stack's own
	it('makes and starts an old stack with the images its services ran, its own file never changed', async () => {
		const dir = '/srv/stacks/shop';
		const file = `services:\n  web:\n    image: nginx:1\n`;
		put(`${dir}/compose.yaml`, file);
		const ran: string[] = [];
		const own: (string | null)[] = [];
		// regression: a file of the user's under the fixed name it had was written over and deleted
		put(`${dir}/.atc-old-images.yaml`, 'mine');
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op !== 'docker.compose' || c.verb === 'down' || c.verb === 'config') return;
			// compose applies the file it is given: the image the containers run is that one's
			ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
			own.push(read(`${dir}/compose.yaml`));
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: DIGEST } });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(ran).toEqual([`create ${DIGEST}`, `up ${DIGEST}`]);
		expect(new Set(own)).toEqual(new Set([file]));
		expect(read(`${dir}/compose.yaml`)).toBe(file);
		expect(read(`${dir}/.atc-old-images.yaml`)).toBe('mine');
		expect(read(`${dir}/${oldImagesFile({ web: DIGEST })}`)).toBeNull();
	});
	// regression: the image id a container names (sha256: and 64 hex) never matched the 12 hex the
	// image list gives: an old stack of images built here was taken for one whose images were gone
	it('makes an old stack of images built here again with them', async () => {
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: shop-web:1\n`);
		const id = `sha256:${'1'.repeat(64)}`;
		world.images = [
			{ id: '1'.repeat(12), tags: ['shop-web:1'], digests: [], size: 1, created: NOW }
		];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: id } });
		try {
			expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual(
				[]
			);
		} finally {
			world.images = [];
		}
		expect(ran).toEqual([`create ${'1'.repeat(12)}`, `up ${'1'.repeat(12)}`]);
		expect(world.calls).not.toContain('docker.image.pull');
	});
	// regression: a service whose image came from an anchor kept its tag, and the old stack came back
	// with the tag's new image; one that cannot be pinned is not started at all
	it('makes an old stack with an anchored image again with its own image, or not at all', async () => {
		const dir = '/srv/stacks/shop';
		const pin = `shop@sha256:${'2'.repeat(64)}`;
		world.images = [{ id: '2'.repeat(12), tags: [], digests: [pin], size: 1, created: NOW }];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/ {4}image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		const base = `x-base: &base\n  image: shop:2\nservices:\n`;
		try {
			put(`${dir}/compose.yaml`, `${base}  web:\n    <<: *base\n`);
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual(
				[]
			);
			expect(ran).toEqual([`create ${pin}`, `up ${pin}`]);
			expect(read(`${dir}/compose.yaml`)).toBe(`${base}  web:\n    <<: *base\n`);

			ran.length = 0;
			world.containers = [];
			put(`${dir}/compose.yaml`, `${base}  web: *base\n`);
			journal({ kind: 'stack', name: 'shop', dir, images: { web: pin } });
			const failed = (await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed;
			expect(failed?.join(' ')).toContain(
				m.restore_error_unpinned({ name: 'shop', services: 'web' })
			);
			expect(ran).toEqual([]);
		} finally {
			world.images = [];
		}
	});
	// regression: an image built here is named by digest after its build; once its tag moved on, that
	// digest was asked for at a registry that never had it, and the restore ended
	it('finds an image here by its content, whatever its name now', () => {
		const hash = 'e'.repeat(64);
		const images = [
			{ id: 'e'.repeat(12), digests: [`shop-old@sha256:${hash}`] },
			{ id: 'f'.repeat(12), digests: [`nginx@sha256:${'f'.repeat(64)}`] }
		];
		expect(localImage(images, `nginx@sha256:${'f'.repeat(64)}`)).toBe(
			`nginx@sha256:${'f'.repeat(64)}`
		);
		expect(localImage(images, `shop-web@sha256:${hash}`)).toBe('e'.repeat(12));
		expect(localImage(images, `sha256:${hash}`)).toBe('e'.repeat(12));
		expect(localImage(images, `shop-web@sha256:${'a'.repeat(64)}`)).toBeNull();
		expect(localImage(images, 'shop-web:1')).toBeNull();
	});
	it('starts an old stack made before a cut from the same pinned images', async () => {
		const dir = '/srv/stacks/shop';
		put(`${dir}/compose.yaml`, `services:\n  web:\n    image: nginx:1\n`);
		// made before the panel ended: made to the end (compose adds only what is missing), then up
		world.containers = ['shop-web-1'];
		const ran: string[] = [];
		seen((op, p) => {
			const c = p as { verb: string; file: string };
			if (op === 'docker.compose' && c.verb !== 'down' && c.verb !== 'config')
				ran.push(`${c.verb} ${/image: (\S+)/.exec(read(`${dir}/${c.file}`) ?? '')?.[1]}`);
		});
		journal({ kind: 'stack', name: 'shop', dir, images: { web: DIGEST } });
		expect((await endInterruptedRestore({ db, agent: { call } as AgentLike }))?.failed).toEqual([]);
		expect(ran).toEqual([`create ${DIGEST}`, `up ${DIGEST}`]);
	});
});
