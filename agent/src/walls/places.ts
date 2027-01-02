// Where the containers of an app under rules are: the bridges of Docker they are on, with every
// other container there, and why some of them cannot be held to rules.
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { api, COMPOSE_LABEL, json, type RawContainer } from '../ops/docker-engine.ts';
import type { RawNetwork } from '../ops/docker-networks.ts';
import type { WalledBridge } from './ruleset.ts';

type Target = OpParams<'walls.apply'>['targets'][number];
export type WallProblem = OpResult<'walls.status'>['problems'][number];

type Attached = { NetworkID?: string; IPAddress?: string; GlobalIPv6Address?: string } | null;
type Container = Omit<RawContainer, 'NetworkSettings'> & {
	NetworkSettings?: { Networks?: Record<string, Attached> };
};
export type DockerView = {
	containers: readonly Container[];
	networks: readonly Pick<RawNetwork, 'Id' | 'Name' | 'Driver' | 'Options'>[];
};

export const readDocker = async (): Promise<DockerView> => ({
	containers: json<Container[]>(await api('GET', '/containers/json')),
	networks: json<RawNetwork[]>(await api('GET', '/networks'))
});

/** The device a bridge network has on the server. */
const deviceOf = (n: DockerView['networks'][number]): string =>
	n.Options?.['com.docker.network.bridge.name'] ??
	(n.Name === 'bridge' ? 'docker0' : `br-${n.Id.slice(0, 12)}`);

const nameOf = (c: Container): string => (c.Names?.[0] ?? '').replace(/^\//, '');

/** Which of the targets a container belongs to, by its place in the list. */
function ownerOf(c: Container, targets: readonly Target[]): number | null {
	const project = c.Labels?.[COMPOSE_LABEL];
	const at = targets.findIndex((t) => t.kind === 'stack' && t.target === project);
	return at < 0 ? null : at;
}

/**
 * `number` of a member is its target's place in `targets`. A container on the network of the server
 * has no address of its own, and one on a network that is no bridge does not pass the server's
 * rules: both are told instead of being taken for held.
 */
export function placesOf(
	{ containers, networks }: DockerView,
	targets: readonly Target[]
): { bridges: WalledBridge[]; allBridges: string[]; problems: WallProblem[] } {
	const byId = new Map(networks.map((n) => [n.Id, n]));
	const problems: WallProblem[] = [];
	const members = new Map<string, { address: string; number: number | null }[]>();
	const tell = (number: number, c: Container, reason: WallProblem['reason']) => {
		const { kind, target } = targets[number]!;
		problems.push({ kind, target, container: nameOf(c), reason });
	};
	for (const c of containers) {
		const number = ownerOf(c, targets);
		const mode = c.HostConfig?.NetworkMode ?? '';
		if (number !== null && mode === 'host') tell(number, c, 'host');
		// it uses the addresses of another container, which are held to that one's rules
		if (number !== null && mode.startsWith('container:')) {
			const other = containers.find((x) => x.Id === mode.slice('container:'.length));
			if (!other || ownerOf(other, targets) !== number) tell(number, c, 'shared');
		}
		if (mode === 'host') continue;
		for (const [name, at] of Object.entries(c.NetworkSettings?.Networks ?? {})) {
			if (!at) continue;
			const network = byId.get(at.NetworkID ?? '') ?? networks.find((n) => n.Name === name);
			if (network?.Driver !== 'bridge') {
				if (number !== null && network?.Driver !== 'null') tell(number, c, 'driver');
				continue;
			}
			const device = deviceOf(network);
			const there = members.get(device) ?? [];
			for (const address of [at.IPAddress, at.GlobalIPv6Address])
				if (address) there.push({ address, number });
			members.set(device, there);
		}
	}
	return {
		bridges: [...members]
			.filter(([, list]) => list.some((m) => m.number !== null))
			.map(([device, list]) => ({ device, members: list }))
			.sort((a, b) => a.device.localeCompare(b.device)),
		allBridges: networks
			.filter((n) => n.Driver === 'bridge')
			.map(deviceOf)
			.sort(),
		problems
	};
}
