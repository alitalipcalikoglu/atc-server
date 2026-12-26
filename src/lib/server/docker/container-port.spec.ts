import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockerContainer } from '#lib/shared/agent/ops.js';

const docker = vi.hoisted(() => ({ list: (): Promise<unknown[]> => Promise.resolve([]) }));
vi.mock('#lib/server/docker/docker.js', async (orig) => ({
	...(await orig<typeof import('#lib/server/docker/docker.js')>()),
	listContainers: () => docker.list()
}));

const { checkContainer } = await import('#lib/server/sites/container-sites.js');
const { config } = await import('#lib/server/config.js');
const { PANEL_TARGET } = await import('#lib/server/sites/sites.js');

const container = (name: string, o: Partial<DockerContainer> = {}): DockerContainer => ({
	id: name,
	name,
	image: 'x',
	state: 'running',
	status: '',
	created: '',
	labels: {},
	ports: [{ ip: null, host: null, container: 80, proto: 'tcp' }],
	managed: false,
	composeProject: null,
	addresses: ['172.20.0.2'],
	hostNetwork: false,
	imageUpdate: false,
	...o
});

beforeEach(() => {
	docker.list = () =>
		Promise.resolve([
			container('web'),
			container('host', { hostNetwork: true, addresses: [], ports: [] })
		]);
});

// audit 2026-12-23: a container on the server's own network answers at 127.0.0.1, so its port
// could be the panel's
describe('the container a site form names', () => {
	it('has to be there', async () => {
		await expect(checkContainer('web', 80)).resolves.toBeUndefined();
		await expect(checkContainer('gone', 80)).rejects.toMatchObject({ field: 'container' });
		// one that was chosen before may be away for now, and Docker with it
		await expect(checkContainer('gone', 80, true)).resolves.toBeUndefined();
		docker.list = () => Promise.reject(new Error('docker is down'));
		await expect(checkContainer('web', 80, true)).resolves.toBeUndefined();
		await expect(checkContainer('web', 80)).rejects.toThrow('docker is down');
	});

	it('cannot answer at the port of the panel', async () => {
		const refused = { field: 'containerPort', message: PANEL_TARGET };
		docker.list = () =>
			Promise.resolve([
				container('host', {
					hostNetwork: true,
					addresses: [],
					ports: [{ ip: null, host: null, container: config.PORT, proto: 'tcp' }]
				}),
				container('web')
			]);
		await expect(checkContainer('host', config.PORT)).rejects.toMatchObject(refused);
		await expect(checkContainer('host', config.PORT, true)).rejects.toMatchObject(refused);
		// the same port inside a container with an address of its own is that container's
		await expect(checkContainer('web', config.PORT)).resolves.toBeUndefined();
	});
});
