// Where the containers of an app under rules are: the bridges of Docker they are on, with every
// other container there, and why some of them cannot be held to rules.
import type { OpParams, OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { api, COMPOSE_LABEL, json, type RawContainer } from '../ops/docker-engine.ts';
import type { RawNetwork } from '../ops/docker-networks.ts';
import type { Port } from './ports.ts';
import type { SharedBridge, WalledBridge } from './ruleset.ts';

type Target = OpParams<'walls.apply'>['targets'][number];
export type WallProblem = OpResult<'walls.status'>['problems'][number];

type Attached = { NetworkID?: string; IPAddress?: string; GlobalIPv6Address?: string } | null;
type Container = Omit<RawContainer, 'NetworkSettings'> & {
	NetworkSettings?: { Networks?: Record<string, Attached> };
};
export type DockerView = {
	containers: readonly Container[];
	networks: readonly Pick<
		RawNetwork,
		'Id' | 'Name' | 'Driver' | 'Options' | 'Labels' | 'IPAM' | 'EnableIPv6'
	>[];
};
/** A port a container has on the server; `address` is null when it has it on every address. */
export type Published = {
	address: string | null;
	port: number;
	proto: 'tcp' | 'udp';
	container: string;
	project: string | undefined;
};
/** The network the panel puts its databases on, and every app that wants one of them. */
const PANEL_NETWORK = 'atc';
/** On every container of a database of the panel. */
const DATABASE_LABEL = 'atc.database';

/** Stopped containers too: the networks they come back to are theirs. */
export const readDocker = async (): Promise<DockerView> => ({
	containers: json<Container[]>(await api('GET', '/containers/json?all=1')),
	networks: json<RawNetwork[]>(await api('GET', '/networks'))
});

/** The device a bridge network has on the server. */
const deviceOf = (n: DockerView['networks'][number]): string =>
	n.Options?.['com.docker.network.bridge.name'] ??
	(n.Name === 'bridge' ? 'docker0' : `br-${n.Id.slice(0, 12)}`);

const nameOf = (c: Container): string => (c.Names?.[0] ?? '').replace(/^\//, '');

const projectOf = (c: Container): string | undefined => c.Labels?.[COMPOSE_LABEL];
const runs = (c: Container): boolean => c.State === 'running' || c.State === 'paused';

/** Which of the targets a container belongs to, by its place in the list. */
const ownerOf = (project: string | undefined, targets: readonly Target[]): number | null => {
	const at = targets.findIndex((t) => t.kind === 'stack' && t.target === project);
	return at < 0 ? null : at;
};

const attached = (
	c: Container
): { name: string; at: NonNullable<Attached>; addresses: string[] }[] =>
	Object.entries(c.NetworkSettings?.Networks ?? {}).flatMap(([name, at]) =>
		at
			? [{ name, at, addresses: [at.IPAddress, at.GlobalIPv6Address].flatMap((a) => a || []) }]
			: []
	);

/** What one app was given of the others on this server: containers by name, stacks by project. */
type Given = Pick<NonNullable<Target['near']>, 'containers' | 'stacks'>;
export const isGiven =
	(near: Given) =>
	(c: { container: string; project: string | undefined }): boolean =>
		near.containers.includes(c.container) ||
		(c.project !== undefined && near.stacks.includes(c.project));

/** The addresses of the running containers an app was given. */
export const givenAddresses = ({ containers }: DockerView, near: Given): string[] =>
	containers
		.filter((c) => runs(c) && isGiven(near)({ container: nameOf(c), project: projectOf(c) }))
		.flatMap((c) => attached(c).flatMap((a) => a.addresses))
		.sort();

/** The ports the running containers have on the server. */
export const publishedBy = ({ containers }: DockerView): Published[] =>
	containers.filter(runs).flatMap((c) =>
		(c.Ports ?? []).flatMap((p) =>
			p.PublicPort
				? [
						{
							address: !p.IP || p.IP === '0.0.0.0' || p.IP === '::' ? null : p.IP,
							port: p.PublicPort,
							proto: p.Type === 'udp' ? ('udp' as const) : ('tcp' as const),
							container: nameOf(c),
							project: projectOf(c)
						}
					]
				: []
		)
	);

/** The name behind an address of a container, for what was refused. */
export const namesOf = ({ containers }: DockerView): Map<string, string> =>
	new Map(
		containers.flatMap((c) =>
			attached(c).flatMap((a) => a.addresses.map((x) => [x, nameOf(c)] as const))
		)
	);

type Network = DockerView['networks'][number];
type Member = { container: Container; number: number | null; addresses: string[] };
/** A bridge network with the containers on it; `named`: also those that do not run now. */
type Bridge = { network: Network; device: string; members: Member[]; named: Set<number> };

/** The bridges with everybody on them, and why some containers of the targets cannot be held. */
function bridgesOf(
	{ containers, networks }: DockerView,
	targets: readonly Target[]
): { bridges: Bridge[]; problems: WallProblem[] } {
	const problems: WallProblem[] = [];
	const bridges = networks
		.filter((n) => n.Driver === 'bridge')
		.map((network): Bridge => {
			const maker = ownerOf(network.Labels?.[COMPOSE_LABEL], targets);
			const named = new Set(maker === null ? [] : [maker]);
			return { network, device: deviceOf(network), members: [], named };
		})
		.sort((a, b) => a.device.localeCompare(b.device));
	for (const c of containers) {
		const number = ownerOf(projectOf(c), targets);
		const mode = c.HostConfig?.NetworkMode ?? '';
		const tell = (reason: WallProblem['reason']) => {
			const t = number === null || !runs(c) ? undefined : targets[number];
			if (t) problems.push({ kind: t.kind, target: t.target, container: nameOf(c), reason });
		};
		if (mode === 'host') {
			tell('host');
			continue;
		}
		// it uses the addresses of another container, which are held to that one's rules
		if (mode.startsWith('container:')) {
			const other = containers.find((x) => x.Id === mode.slice('container:'.length));
			if (!other || ownerOf(projectOf(other), targets) !== number) tell('shared');
		}
		for (const { name, at, addresses } of attached(c)) {
			const network =
				networks.find((n) => n.Id === at.NetworkID) ?? networks.find((n) => n.Name === name);
			const bridge = bridges.find((b) => b.network === network);
			if (!bridge) {
				if (network?.Driver !== 'null') tell('driver');
				continue;
			}
			if (number !== null) bridge.named.add(number);
			if (runs(c) && addresses.length) bridge.members.push({ container: c, number, addresses });
		}
	}
	return { bridges, problems };
}

/** A bridge some app under rules shares with containers that are not its own. */
const isShared = ({ network, members, named }: Bridge): boolean =>
	named.size > 0 &&
	(network.Name === PANEL_NETWORK ||
		named.size > 1 ||
		members.some((m) => m.number === null || !named.has(m.number)));

/** The containers whose port on the bridge the rules need (walls/ports.ts). */
export const behindPorts = (view: DockerView, targets: readonly Target[]): Container[] => [
	...new Set(
		bridgesOf(view, targets)
			.bridges.filter(isShared)
			.flatMap((b) => b.members.map((m) => m.container))
	)
];

function sharedBridge(
	{ network, device, members, named }: Bridge,
	targets: readonly Target[],
	ports: ReadonlyMap<string, readonly Port[]>
): SharedBridge {
	const config = network.IPAM?.Config ?? [];
	/** Whom an app under rules may begin to talk to there; null: with everybody. */
	const nearOf = (number: number | null): string[] | null => {
		const near = number === null ? null : targets[number]?.near;
		if (!near || network.Name !== PANEL_NETWORK) return null;
		const given = isGiven(near);
		return [
			...members
				.filter(
					(m) =>
						m.number === number ||
						given({ container: nameOf(m.container), project: projectOf(m.container) })
				)
				.flatMap((m) => m.addresses),
			...config.flatMap((c) => c.Gateway ?? [])
		].sort();
	};
	const limit = (number: number | null) =>
		number !== null && network.Name === PANEL_NETWORK ? targets[number]?.near : undefined;
	const may = (from: Member, to: Member): boolean => {
		const near = limit(from.number);
		return (
			!near ||
			to.number === from.number ||
			isGiven(near)({ container: nameOf(to.container), project: projectOf(to.container) })
		);
	};
	/** A database answers and never begins; an app under rules begins only where it may. */
	const apartOf = (m: Member): string[] =>
		members
			.filter((o) => !may(m, o) && (o.container.Labels?.[DATABASE_LABEL] || !may(o, m)))
			.flatMap((o) => o.addresses)
			.sort();
	return {
		device,
		subnets: config.flatMap((c) => c.Subnet ?? []),
		limited: [...named].some((n) => Boolean(limit(n))),
		members: members
			.flatMap((m) => {
				const port = ports
					.get(m.container.Id)
					?.find((p) => p.addresses.some((a) => m.addresses.includes(a)))?.port;
				return port
					? [
							{
								port,
								number: m.number,
								addresses: [...m.addresses].sort(),
								near: nearOf(m.number),
								apart: apartOf(m)
							}
						]
					: [];
			})
			.sort((a, b) => a.port.localeCompare(b.port))
	};
}

/**
 * `number` of a member is its target's place in `targets`. A container on the network of the server
 * has no address of its own, and one on a network that is no bridge does not pass the server's
 * rules: both are told instead of being taken for held.
 */
export function placesOf(
	view: DockerView,
	targets: readonly Target[],
	ports: ReadonlyMap<string, readonly Port[]> = new Map()
): {
	bridges: WalledBridge[];
	allBridges: string[];
	shared: SharedBridge[];
	problems: WallProblem[];
} {
	const { bridges, problems } = bridgesOf(view, targets);
	const limited = (number: number) => targets[number]?.allow !== null;
	return {
		bridges: bridges
			.filter((b) => [...b.named].some(limited))
			.map(({ device, members }) => ({
				device,
				members: members.flatMap((m) =>
					m.addresses.map((address) => ({
						address,
						number: m.number !== null && limited(m.number) ? m.number : null
					}))
				)
			})),
		allBridges: bridges.map((b) => b.device),
		shared: bridges.filter(isShared).map((b) => sharedBridge(b, targets, ports)),
		problems
	};
}
