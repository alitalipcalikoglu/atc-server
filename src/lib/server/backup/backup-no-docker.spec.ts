import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testDb } from '#lib/server/db/db-testing.js';
import { stack } from '#lib/server/db/schema.js';
import type { Db } from '#lib/server/db/index.js';

const call = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/agent/client.js', () => ({ agent: { call } }));
const { listDockerSources } = await import('./backup-selection.js');

let db: Db;
beforeEach(() => (db = testDb()));
const docker = (installed: boolean | Error) =>
	call.mockImplementation((op: string) =>
		op === 'docker.status' && !(installed instanceof Error)
			? Promise.resolve({ installed })
			: Promise.reject(new Error('connect ENOENT /var/run/docker.sock'))
	);

// regression: on a server without Docker every backup of the night ended as "incomplete"
describe('the Docker part of a backup where Docker does not answer', () => {
	it('is empty on a server that never had it', async () => {
		docker(false);
		expect(await listDockerSources(db)).toEqual([]);
	});

	// regression: what lies in the volumes could not be read, the names of the images were gone by,
	// and the backup was a whole one
	it('asks twice what lies in the volumes, and says so when it stays unknown', async () => {
		let asked = 0;
		const at = '2026-12-30T00:00:00.000Z';
		db.insert(stack).values({ name: 'shop', dir: '/s/shop', createdAt: at, updatedAt: at }).run();
		const volume = { name: 'shop_db', mountpoint: '/v/shop_db', labels: {}, driver: 'local' };
		const answers = (fails: number) =>
			call.mockImplementation((op: string) => {
				if (op !== 'docker.dataKinds')
					return Promise.resolve({ volumes: [volume], containers: [], installed: true });
				return ++asked <= fails
					? Promise.reject(new Error('timeout'))
					: Promise.resolve({ kinds: [], unread: [], cut: [] });
			});
		const why: string[] = [];
		answers(1);
		await listDockerSources(db, undefined, (w) => why.push(w));
		expect([asked, why]).toEqual([2, []]);
		asked = 0;
		answers(9);
		await listDockerSources(db, undefined, (w) => why.push(w));
		expect([asked, why]).toEqual([2, ['timeout']]);
	});

	it('fails where Docker is there and down, cannot be asked, or left its stacks behind', async () => {
		docker(true);
		await expect(listDockerSources(db)).rejects.toThrow('ENOENT');
		docker(new Error('no agent'));
		await expect(listDockerSources(db)).rejects.toThrow('ENOENT');
		docker(false);
		db.insert(stack)
			.values({
				name: 'shop',
				dir: '/var/lib/atc-server/stacks/shop',
				createdAt: '2026-12-30T00:00:00.000Z',
				updatedAt: '2026-12-30T00:00:00.000Z'
			})
			.run();
		await expect(listDockerSources(db)).rejects.toThrow('ENOENT');
	});
});
