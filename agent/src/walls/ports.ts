// The port of the bridge behind which a container sits. A container may write any address and any
// hardware address into its packets (Docker leaves it that right); the port it cannot choose.
import { readFile } from 'node:fs/promises';
import { api, json } from '../ops/docker-engine.ts';
import { exec } from '../exec.ts';

type Link = { ifindex?: number; link_index?: number; ifname?: string };
type Inside = Link & { addr_info?: { local?: string; scope?: string }[] };
export type Port = { port: string; addresses: string[] };

const ipJson = async <T>(args: string[], netns?: string): Promise<T[]> => {
	const [cmd, ...rest] = [...(netns ? ['nsenter', `--net=${netns}`] : []), 'ip', '-j', ...args];
	return JSON.parse((await exec(cmd!, rest, { timeoutMs: 10_000 })).stdout || '[]') as T[];
};

/** From what `ip` says inside a container and on the server. */
export const portsIn = (inside: readonly Inside[], outside: readonly Link[]): Port[] =>
	inside.flatMap((l) => {
		const port = outside.find((o) => o.ifindex === l.link_index && o.link_index === l.ifindex);
		const addresses = (l.addr_info ?? []).flatMap((a) =>
			a.local && a.scope === 'global' ? [a.local] : []
		);
		return port?.ifname && addresses.length ? [{ port: port.ifname, addresses }] : [];
	});

/** Kept by container and networks: a look a minute asks only for what is new. */
let known = new Map<string, Port[]>();

/** The ports of these running containers; one that ended meanwhile has none. */
export async function readPorts(
	containers: readonly { Id: string; NetworkSettings?: unknown }[]
): Promise<Map<string, Port[]>> {
	const next = new Map<string, Port[]>();
	const found = new Map<string, Port[]>();
	let outside: Link[] | null = null;
	for (const c of containers) {
		const key = `${c.Id} ${JSON.stringify(c.NetworkSettings)}`;
		let ports = known.get(key);
		if (!ports) {
			outside ??= await ipJson<Link>(['link', 'show', 'type', 'veth']);
			const pid = json<{ State?: { Pid?: number } }>(await api('GET', `/containers/${c.Id}/json`))
				.State?.Pid;
			if (!pid || !(await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null))) continue;
			ports = portsIn(await ipJson<Inside>(['addr'], `/proc/${pid}/ns/net`), outside);
		}
		// one that is not connected yet is asked for again
		if (ports.length) next.set(key, ports);
		found.set(c.Id, ports);
	}
	known = next;
	return found;
}
