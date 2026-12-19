import { afterEach, describe, expect, it } from 'vitest';
import { claimResources, lockResolvers, resourcesOf, type Lock } from './resource-lock.ts';

const keys = (locks: Lock[]): string[] => locks.map((l) => (l.shared ? `~${l.key}` : l.key));
const held = (locks: Lock[]): (() => void) => {
	const c = claimResources(locks);
	if (typeof c !== 'function') throw new Error(`busy: ${c.busy}`);
	return c;
};

const FULL = 'f3a9c0d1e2b4a5968778695a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4';
const containers: Record<string, { id: string; name: string; project: string | null }> = {
	web: { id: FULL, name: 'web', project: 'blog' },
	f3a9c0d1e2b4: { id: FULL, name: 'web', project: 'blog' },
	[FULL]: { id: FULL, name: 'web', project: 'blog' },
	db: { id: 'd'.repeat(64), name: 'db', project: 'blog' },
	lone: { id: 'e'.repeat(64), name: 'lone', project: null }
};

// a restart clicked while a stop of the same unit ran, or a stack updated twice, fought on the host
describe('resource lock', () => {
	const resolve = lockResolvers.container;
	afterEach(() => (lockResolvers.container = resolve));
	const docker = () =>
		(lockResolvers.container = (ref) => Promise.resolve(containers[ref] ?? null));

	it('names what a changing op acts on, nothing for reads', async () => {
		docker();
		expect(keys(await resourcesOf('service.action', { name: 'nginx.service' }))).toEqual([
			'service:nginx'
		]);
		expect(keys(await resourcesOf('service.action', { name: 'nginx' }))).toEqual(['service:nginx']);
		expect(keys(await resourcesOf('pm2.action', { name: 'app-shop' }))).toEqual(['pm2:app-shop']);
		expect(keys(await resourcesOf('pm2.start', { name: 'app-shop' }))).toEqual(['pm2:app-shop']);
		expect(keys(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual(['stack:blog']);
		expect(keys(await resourcesOf('docker.container.action', { id: 'lone' }))).toEqual([
			`container:${'e'.repeat(64)}`,
			'container-name:lone'
		]);
		expect(await resourcesOf('service.list', {})).toEqual([]);
		expect(await resourcesOf('pm2.list', {})).toEqual([]);
	});

	it('refuses a second op on a held resource until the first lets go; others go on', () => {
		const first = held([{ key: 'service:nginx', label: 'nginx' }]);
		expect(claimResources([{ key: 'service:nginx', label: 'nginx' }])).toEqual({ busy: 'nginx' });
		const other = held([{ key: 'service:caddy', label: 'caddy' }]);
		first();
		first();
		held([{ key: 'service:nginx', label: 'nginx' }])();
		other();
	});

	// the name, the short id and the full id of one container were three locks
	it('holds one container however it is named', async () => {
		docker();
		const byName = held(await resourcesOf('docker.container.action', { id: 'web' }));
		for (const ref of ['f3a9c0d1e2b4', FULL])
			expect(claimResources(await resourcesOf('docker.container.action', { id: ref }))).toEqual({
				busy: 'web'
			});
		// a new container of that name waits for the one being removed
		expect(claimResources(await resourcesOf('docker.container.create', { name: 'web' }))).toEqual({
			busy: 'web'
		});
		byName();
		held(await resourcesOf('docker.container.action', { id: FULL }))();
	});

	// a stack update ran under a restart of one of its containers
	it('keeps stack ops and ops on its containers apart; containers of one stack go on', async () => {
		docker();
		const web = held(await resourcesOf('docker.container.action', { id: 'web' }));
		const db = held(await resourcesOf('docker.container.action', { id: 'db' }));
		expect(claimResources(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual({
			busy: 'blog'
		});
		web();
		expect(claimResources(await resourcesOf('docker.compose', { project: 'blog' }))).toEqual({
			busy: 'blog'
		});
		db();
		const stack = held(await resourcesOf('docker.compose', { project: 'blog' }));
		expect(claimResources(await resourcesOf('docker.container.action', { id: 'db' }))).toEqual({
			busy: 'blog'
		});
		stack();
		held(await resourcesOf('docker.container.action', { id: 'db' }))();
	});

	it('holds an unknown reference as given', async () => {
		docker();
		expect(keys(await resourcesOf('docker.container.action', { id: 'gone' }))).toEqual([
			'container:gone'
		]);
	});
});
