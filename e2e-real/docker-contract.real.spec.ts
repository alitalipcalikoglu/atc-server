// The Docker of the browser tests (docker-fake.ts), held to a real engine: the same steps go to both,
// and what is refused, with which code, and what the lists say afterwards have to be the same (before: only the shape of its answers was checked, and it removed networks, volumes and images
// a real engine keeps because something uses them). Root only; everything it makes is removed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checked } from '#lib/server/agent/checked.js';
import { fakeAgent } from '#lib/server/docker/docker-fake.js';
import { answersOf, checkoutAgent, docker, needs, quietly, type AgentStep } from './lib.js';

const ready = process.getuid?.() === 0;
needs(ready, 'docker-contract.real: skipped, it needs root');

const P = 'atc-contract';
/** An image of its own: one with a second name only loses the name when it is removed. */
const IMAGE = 'atc-contract/own:1';
const box = (name: string, more: object = {}) => ({
	name: `${P}-${name}`,
	image: IMAGE,
	cmd: ['sleep', '600'],
	start: true,
	restartPolicy: 'no',
	...more
});

const ours = <T extends { name: string }>(list: T[]) => list.filter((x) => x.name.startsWith(P));
const containers = (a: { containers: { name: string; state: string }[] }) =>
	ours(a.containers)
		.map((c) => `${c.name} ${c.state}`)
		.sort();
const volumes = (a: { volumes: { name: string; inUse: boolean }[] }) =>
	ours(a.volumes)
		.map((v) => `${v.name} ${v.inUse}`)
		.sort();
const networks = (a: { networks: { name: string; internal: boolean; containers: string[] }[] }) =>
	ours(a.networks)
		.map((n) => `${n.name} ${n.internal} ${n.containers.join()}`)
		.sort();
const all = { all: true };
const steps: AgentStep[] = [
	['docker.network.create', { name: `${P}-net`, internal: false }],
	['docker.network.create', { name: `${P}-net`, internal: false }],
	['docker.network.create', { name: 'bridge', internal: false }],
	['docker.network.ensure', { name: `${P}-net` }, (a: { created: boolean }) => a.created],
	['docker.network.ensure', { name: `${P}-new` }, (a: { created: boolean }) => a.created],
	['docker.volume.create', { name: `${P}-data` }, (a: { name: string }) => a.name],
	['docker.volume.create', { name: `${P}-data` }, (a: { name: string }) => a.name],
	['docker.volumes', {}, volumes],
	[
		'docker.container.create',
		box('one', {
			network: `${P}-net`,
			volumes: [{ name: `${P}-data`, path: '/data' }],
			ports: [{ host: 18931, container: 80 }]
		})
	],
	['docker.container.create', box('one')],
	['docker.container.create', box('lost', { network: `${P}-none` })],
	['docker.container.create', box('port', { ports: [{ host: 18931, container: 80 }] })],
	['docker.container.create', box('no-image', { image: 'atc-contract/none:1' })],
	['docker.container.create', box('idle', { start: false })],
	['docker.containers', all, containers],
	['docker.volumes', {}, volumes],
	['docker.networks', { containers: true }, networks],
	// what something uses stays
	['docker.volume.remove', { name: `${P}-data` }],
	['docker.network.remove', { name: `${P}-net` }],
	['docker.network.update', { name: `${P}-net`, internal: true }],
	['docker.image.remove', { id: IMAGE }],
	['docker.network.remove', { name: 'bridge' }],
	['docker.network.remove', { name: 'atc' }],
	['docker.network.update', { name: 'atc', internal: true }],
	// what is not there
	['docker.volume.remove', { name: `${P}-none` }],
	['docker.network.remove', { name: `${P}-none` }],
	['docker.network.update', { name: `${P}-none`, internal: true }],
	['docker.image.remove', { id: 'atc-contract/none:1' }],
	['docker.container.inspect', { id: `${P}-none` }],
	['docker.container.action', { id: `${P}-none`, action: 'start' }],
	['docker.container.rename', { id: `${P}-none`, name: `${P}-x` }],
	// changes
	['docker.container.rename', { id: `${P}-idle`, name: `${P}-one` }],
	['docker.container.rename', { id: `${P}-idle`, name: `${P}-calm` }],
	['docker.container.action', { id: `${P}-one`, action: 'stop', timeoutSec: 1 }],
	['docker.container.action', { id: `${P}-one`, action: 'stop', timeoutSec: 1 }],
	['docker.container.action', { id: `${P}-one`, action: 'kill' }],
	// a stopped container still needs its network: without it, it never starts again
	['docker.networks', { containers: true }, networks],
	['docker.network.remove', { name: `${P}-net` }],
	['docker.network.update', { name: `${P}-net`, internal: true }],
	['docker.containers', all, containers],
	['docker.volumes', {}, volumes],
	['docker.volume.remove', { name: `${P}-data` }],
	['docker.container.action', { id: `${P}-one`, action: 'start' }],
	['docker.container.action', { id: `${P}-one`, action: 'start' }],
	['docker.container.action', { id: `${P}-one`, action: 'restart', timeoutSec: 1 }],
	['docker.containers', all, containers],
	['docker.container.action', { id: `${P}-one`, action: 'remove' }],
	['docker.container.action', { id: `${P}-calm`, action: 'remove' }],
	['docker.containers', all, containers],
	['docker.volumes', {}, volumes],
	['docker.image.remove', { id: IMAGE }],
	['docker.network.update', { name: `${P}-net`, newName: `${P}-new`, internal: true }],
	['docker.network.update', { name: `${P}-net`, newName: 'atc', internal: true }],
	['docker.network.update', { name: `${P}-net`, newName: `${P}-inner`, internal: true }],
	['docker.networks', { containers: true }, networks],
	['docker.network.remove', { name: `${P}-inner` }],
	['docker.network.remove', { name: `${P}-new` }],
	['docker.volume.remove', { name: `${P}-data` }],
	['docker.volumes', {}, volumes],
	['docker.networks', { containers: true }, networks]
];

const sweep = () => {
	for (const name of ['one', 'port', 'idle', 'calm', 'lost', 'no-image', 'seed'])
		quietly(() => docker('rm', '-f', `${P}-${name}`));
	for (const name of ['net', 'new', 'inner'])
		quietly(() => docker('network', 'rm', `${P}-${name}`));
	quietly(() => docker('volume', 'rm', '-f', `${P}-data`));
	quietly(() => docker('rmi', '-f', IMAGE));
};

describe.skipIf(!ready)('what the containers use', () => {
	const clean = () =>
		['busy', 'calm'].forEach((n) => quietly(() => docker('rm', '-f', `${P}-${n}`)));
	beforeAll(clean);
	afterAll(clean);

	// regression: a container at full load that had been running for a while read 0.13 %
	it('is what they use now: one at full load a whole core, one at rest nothing', async () => {
		const run = (name: string, cmd: string) =>
			docker('run', '-d', '--name', `${P}-${name}`, 'busybox:stable', 'sh', '-c', cmd).trim();
		// at rest first, so that its average since the start is far from what it uses now
		const busy = run('busy', 'sleep 20; while :; do :; done');
		const calm = run('calm', 'sleep 600');
		await new Promise((done) => setTimeout(done, 22_000));
		const agent = await checkoutAgent();
		const { stats } = await agent.call('docker.stats', {});
		const of = (id: string) => stats.find((s) => s.id === id.slice(0, 12))!;
		expect(of(busy).cpuPct).toBeGreaterThan(60);
		expect(of(busy).cpuPct).toBeLessThan(140);
		expect(of(calm).cpuPct).toBeLessThan(2);
		expect(of(calm).memoryBytes).toBeGreaterThan(0);
	}, 90_000);
});

describe.skipIf(!ready)('the Docker of the browser tests', () => {
	beforeAll(sweep);
	afterAll(sweep);

	it('answers every step as a real engine does', async () => {
		docker('pull', '-q', 'busybox:stable');
		docker('create', '--name', `${P}-seed`, 'busybox:stable');
		docker('commit', '-m', P, `${P}-seed`, IMAGE);
		docker('rm', `${P}-seed`);
		await fakeAgent.call('docker.image.pull', { image: IMAGE });
		const real = await answersOf(await checkoutAgent(), steps);
		expect(await answersOf(checked(fakeAgent), steps)).toEqual(real);
		// the steps reach what they are for: some are refused, each for its own reason
		const codes = real.map((l) => /refused: (\w+)$/.exec(l)?.[1]).filter(Boolean);
		expect(new Set(codes)).toEqual(new Set(['conflict', 'forbidden', 'not_found', 'exec_failed']));
	});
});
