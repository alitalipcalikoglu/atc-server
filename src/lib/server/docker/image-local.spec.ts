import { beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { op: string; params: Record<string, unknown>; opts?: Record<string, unknown> };
const host = vi.hoisted(() => ({ calls: [] as Call[], tagged: 'sha256:one' }));
vi.mock('#lib/server/agent/client.js', () => ({
	agent: {
		call: (op: string, params: Record<string, unknown>, opts?: Record<string, unknown>) => {
			host.calls.push({ op, params, opts });
			if (op === 'docker.container.inspect')
				return Promise.resolve({
					state: 'exited',
					exitCode: 0,
					mounts: [],
					image: 'redis:latest',
					imageId: 'sha256:one'
				});
			if (op === 'docker.image.config') return Promise.resolve({ id: host.tagged });
			return Promise.resolve({ id: 'new' });
		}
	}
}));
vi.mock('#lib/server/docker/container-swap.js', () => ({
	swapContainer: (_a: unknown, _c: unknown, create: () => Promise<{ id: string }>) => create()
}));
import { recreateContainer, type ContainerCreateInput } from './docker.js';
import { follow, resetJobs } from '#lib/server/platform/jobs.js';

const input: ContainerCreateInput = {
	name: 'cache',
	image: 'redis:latest',
	env: {},
	ports: [],
	volumes: [],
	restartPolicy: 'unless-stopped',
	networks: ['atc'],
	memoryBytes: 0,
	nanoCpus: 0
};
const again = (over: Partial<ContainerCreateInput> = {}, opts?: { newImage?: boolean }) =>
	follow(recreateContainer({ id: 'c1', name: 'cache' }, { ...input, ...over }, opts), () => {});
const made = () => host.calls.find((c) => c.op === 'docker.container.create')?.params.image;
const pulled = () => host.calls.filter((c) => c.op === 'docker.image.pull');
beforeEach(() => {
	resetJobs();
	host.calls = [];
	host.tagged = 'sha256:one';
});

// regression: other memory or another port brought the newest image of the tag with it, and could
// not be saved at all while the registry did not answer
describe('a container that is made again', () => {
	it('keeps the image it runs while its name stays', async () => {
		await again();
		expect(pulled()).toEqual([]);
		expect(made()).toBe('redis:latest');
		host.calls = [];
		// the tag was pulled for something else meanwhile
		host.tagged = 'sha256:two';
		await again();
		expect(made()).toBe('sha256:one');
	});

	it('brings another one when that is asked for, however long it takes', async () => {
		await again({ image: 'redis:8' });
		expect(made()).toBe('redis:8');
		await again({}, { newImage: true });
		expect(pulled().map((c) => c.params.image)).toEqual(['redis:8', 'redis:latest']);
		// regression: thirty minutes for all of it cut a large image on a slow line
		for (const { opts } of pulled()) {
			expect(opts).not.toHaveProperty('timeoutMs');
			expect(opts).toMatchObject({ idleMs: 30 * 60_000 });
		}
	});
});
