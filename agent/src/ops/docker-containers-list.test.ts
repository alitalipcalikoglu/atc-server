// regression: every list of the containers asked up to three more questions for each one
// whose image name had moved on, all at once, and again at the next list five seconds later
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({
	asked: [] as string[],
	open: 0,
	most: 0,
	root: '/var/lib/docker'
}));
const ID = (n: number) => `${n}`.padStart(64, 'a');
const IMAGE = (n: number) => `sha256:${`${n}`.padStart(64, 'b')}`;
vi.mock('./docker-engine.ts', async (actual) => ({
	...(await actual<typeof import('./docker-engine.ts')>()),
	dockerRoot: () => Promise.resolve(engine.root),
	api: async (_method: string, path: string) => {
		engine.asked.push(path.split('?')[0] ?? path);
		engine.most = Math.max(engine.most, ++engine.open);
		await new Promise((r) => setTimeout(r, 2));
		engine.open--;
		const body = path.startsWith('/containers/json')
			? Array.from({ length: 12 }, (_, i) => ({
					Id: ID(i),
					Names: [`/c${i}`],
					Image: IMAGE(i),
					ImageID: IMAGE(i),
					State: 'running',
					Status: 'Up 2 hours',
					Created: 1
				}))
			: path.startsWith('/containers/')
				? {
						Id: path.split('/')[2],
						Config: { Image: 'nginx:1' },
						LogPath: `${engine.root}/containers/${path.split('/')[2]}-json.log`
					}
				: { Id: IMAGE(99), RepoTags: ['nginx:1'], RepoDigests: [] };
		return { status: 200, body: JSON.stringify(body), headers: {} };
	}
}));

const { callOp } = await import('./op-call.ts');

const { containerLogFiles, stopContainer } = await import('./docker-containers.ts');
const inspects = () => engine.asked.filter((p) => /^\/containers\/a+\d*\/json$/.test(p)).length;

beforeEach(() => {
	engine.asked = [];
	engine.most = 0;
});

describe('the list of containers', () => {
	it('asks nothing more when only addresses are wanted', async () => {
		const { containers } = await callOp('docker.containers', {
			all: true,
			managed: false,
			images: false
		});
		expect(containers).toHaveLength(12);
		expect(engine.asked).toEqual(['/containers/json']);
	});

	it('looks up a few images at a time, and what a container was made from only once', async () => {
		const first = await callOp('docker.containers', { all: true, managed: false });
		expect(first.containers[0]?.image).toBe('nginx:1');
		expect(inspects()).toBe(12);
		expect(engine.most).toBeLessThanOrEqual(4);
		engine.asked = [];
		const second = await callOp('docker.containers', { all: true, managed: false });
		expect(second.containers[0]?.image).toBe('nginx:1');
		expect(inspects()).toBe(0);
	});
});

describe('the log files of the containers', () => {
	it('are asked for once, and again when the data folder of Docker moved', async () => {
		expect((await containerLogFiles())[0]?.path).toMatch(/^\/var\/lib\/docker\//);
		expect(inspects()).toBe(12);
		engine.asked = [];
		expect(await containerLogFiles()).toHaveLength(12);
		expect(inspects()).toBe(0);
		engine.root = '/mnt/big/docker';
		expect((await containerLogFiles())[0]?.path).toMatch(/^\/mnt\/big\/docker\//);
		expect(inspects()).toBe(12);
	});
});

describe('a container that is stopped for good', () => {
	const asked = (states: { Running: boolean; Restarting?: boolean }[], refuse = 0) => {
		const calls: string[] = [];
		const ask = ((method: string) => {
			calls.push(method);
			if (method === 'POST' && calls.filter((c) => c === 'POST').length <= refuse)
				return Promise.reject(new Error('no answer'));
			if (method === 'POST') return Promise.resolve({ status: 204, body: '' });
			const State = states.length > 1 ? states.shift() : states[0];
			return Promise.resolve({ status: 200, body: JSON.stringify({ State }) });
		}) as unknown as NonNullable<Parameters<typeof stopContainer>[1]>;
		return { calls, ask };
	};
	it('is looked at after the stop, which is repeated when its restart rule was faster', async () => {
		const once = asked([{ Running: false }]);
		await stopContainer('a', once.ask, 0);
		expect(once.calls).toEqual(['POST', 'GET']);
		const again = asked([{ Running: false, Restarting: true }, { Running: false }]);
		await stopContainer('a', again.ask, 0);
		expect(again.calls).toEqual(['POST', 'GET', 'POST', 'GET']);
	});
	it('is said not to be when it runs on or Docker refuses', async () => {
		await expect(stopContainer('a', asked([{ Running: true }]).ask, 0)).rejects.toThrow('again');
		await expect(stopContainer('a', asked([{ Running: false }], 3).ask, 0)).rejects.toThrow('no');
	});
});
