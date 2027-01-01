// Networks. Part of docker.ts, which everything imports.
import { notUndone } from '../undone.ts';
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { defineOp } from './registry.ts';
import {
	json,
	api,
	MANAGED_LABEL,
	DEFAULT_NETWORK,
	toContainer,
	type RawContainer
} from './docker-engine.ts';
import { log } from '../log.ts';
import { cleanup } from '../cancel.ts';

// ---- networks ----------------------------------------------------------------------------------
export type RawNetwork = {
	Id: string;
	Name: string;
	Driver: string;
	Scope: string;
	Internal?: boolean;
	EnableIPv6?: boolean;
	Options?: Record<string, string> | null;
	Labels?: Record<string, string> | null;
	IPAM?: {
		Driver?: string;
		Config?: { Subnet?: string; Gateway?: string; IPRange?: string }[] | null;
	};
};

/** The create body that makes `n` again as it was (its subnet too). */
export const networkAgain = (n: RawNetwork) => ({
	Name: n.Name,
	Driver: n.Driver || 'bridge',
	Internal: n.Internal ?? false,
	EnableIPv6: n.EnableIPv6 ?? false,
	CheckDuplicate: true,
	Options: n.Options ?? {},
	Labels: n.Labels ?? {},
	...(n.IPAM?.Config?.length
		? { IPAM: { Driver: n.IPAM.Driver ?? 'default', Config: n.IPAM.Config } }
		: {})
});
/** How long putting a network or a container back may take. */
export const UNDO_MS = 30_000;

/**
 * The create body of `n` under another name or with another `Internal`: everything else it had (a
 * subnet chosen by hand, IPv6, the driver's options such as the MTU) stays. A change of the name
 * made the network again with none of them and said nothing.
 */
export const networkChanged = (n: RawNetwork, name: string, internal: boolean) => ({
	...networkAgain(n),
	Name: name,
	Internal: internal,
	Options: { ...(n.Options ?? {}), 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
	Labels: { ...(n.Labels ?? {}), [MANAGED_LABEL]: 'true' }
});
/**
 * The containers of each network, stopped ones too. A network names those that run and no others:
 * one that only a stopped container used was shown as empty and could be removed, and the container
 * never started again (it keeps the id, so a new network of that name does not help either).
 */
async function networkUsers(): Promise<Map<string, string[]>> {
	const users = new Map<string, string[]>();
	for (const c of json<RawContainer[]>(await api('GET', '/containers/json?all=true')))
		for (const network of Object.keys(c.NetworkSettings?.Networks ?? {}))
			users.set(network, [...(users.get(network) ?? []), toContainer(c).name]);
	return users;
}
async function refuseUsed(network: string): Promise<void> {
	const users = (await networkUsers()).get(network);
	if (users)
		throw new AgentError('conflict', `${network} has containers attached: ${users.join(', ')}`);
}
const BUILTIN_NETWORKS = new Set(['bridge', 'host', 'none']);

defineOp('docker.networks', async ({ containers }) => {
	const list = json<RawNetwork[]>(await api('GET', '/networks'));
	// only when the caller shows the attached containers (a name picker does not)
	const users = containers ? await networkUsers() : new Map<string, string[]>();
	const networks: OpResult<'docker.networks'>['networks'] = list.map((n) => ({
		id: n.Id.slice(0, 12),
		name: n.Name,
		driver: n.Driver,
		scope: n.Scope,
		internal: n.Internal ?? false,
		subnet: n.IPAM?.Config?.[0]?.Subnet ?? null,
		containers: users.get(n.Name) ?? [],
		builtin: BUILTIN_NETWORKS.has(n.Name),
		managed: (n.Labels ?? {})[MANAGED_LABEL] === 'true' || n.Name === DEFAULT_NETWORK
	}));
	networks.sort((a, b) => a.name.localeCompare(b.name));
	return { networks };
});

defineOp('docker.network.create', async ({ name, internal }) => {
	if (BUILTIN_NETWORKS.has(name)) throw new AgentError('conflict', `${name} is built in`);
	const n = json<{ Id: string }>(
		await api('POST', '/networks/create', {
			Name: name,
			Driver: 'bridge',
			Internal: internal,
			CheckDuplicate: true,
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { [MANAGED_LABEL]: 'true' }
		})
	);
	return { ok: true as const, id: n.Id.slice(0, 12) };
});

defineOp('docker.network.remove', async ({ name }) => {
	if (BUILTIN_NETWORKS.has(name) || name === DEFAULT_NETWORK)
		throw new AgentError('forbidden', `${name} cannot be removed`);
	await refuseUsed(name);
	await api('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, 60_000);
	return { ok: true as const };
});

defineOp('docker.network.update', async ({ name, newName, internal }) => {
	if (BUILTIN_NETWORKS.has(name) || name === DEFAULT_NETWORK)
		throw new AgentError('forbidden', `${name} cannot be changed`);
	const target = newName ?? name;
	if (target !== name && (BUILTIN_NETWORKS.has(target) || target === DEFAULT_NETWORK))
		throw new AgentError('conflict', `${target} is reserved`);
	const full = json<RawNetwork>(await api('GET', `/networks/${encodeURIComponent(name)}`));
	await refuseUsed(name);
	// the new name must be free before the old network goes, or the rename loses the network
	if (target !== name) {
		const taken = await api('GET', `/networks/${encodeURIComponent(target)}`).then(
			() => true,
			() => false
		);
		if (taken) throw new AgentError('conflict', `${target} already exists`);
	}
	const body = networkChanged(full, target, internal);
	try {
		await api('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, 60_000);
		const n = json<{ Id: string }>(await api('POST', '/networks/create', body));
		return { ok: true as const, id: n.Id.slice(0, 12) };
	} catch (e) {
		// The old network may be gone and the new one not made (refused, or the op was cancelled
		// between the two): the old one comes back as it was, so a failed change never loses the
		// network. Under a signal of its own: a cancelled op sends no request any more, and that is
		// when this is needed.
		await cleanup(async () => {
			const there = async (n: string): Promise<boolean> =>
				api('GET', `/networks/${encodeURIComponent(n)}`).then(
					() => true,
					(err: unknown) => {
						if (err instanceof AgentError && err.code === 'not_found') return false;
						throw err;
					}
				);
			if ((await there(target)) || (await there(name))) return;
			await api('POST', '/networks/create', networkAgain(full));
			log.warn({ network: name }, 'docker: the network was put back as it was');
		}, UNDO_MS).catch((err: unknown) => {
			log.error({ err, network: name }, 'docker: the network could not be made again');
			// the caller heard only why the change failed, and went on as if the network were there
			throw notUndone(e, [{ what: `the network ${name}, which is gone`, err }]);
		});
		throw e;
	}
});

// ---- networks ----------------------------------------------------------------------------------
export async function ensureNetwork(name: string): Promise<{ id: string; created: boolean }> {
	try {
		const n = json<{ Id: string }>(await api('GET', `/networks/${encodeURIComponent(name)}`));
		return { id: n.Id.slice(0, 12), created: false };
	} catch (e) {
		if (!(e instanceof AgentError) || e.code !== 'not_found') throw e;
	}
	const n = json<{ Id: string }>(
		await api('POST', '/networks/create', {
			Name: name,
			Driver: 'bridge',
			Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
			Labels: { [MANAGED_LABEL]: 'true' }
		})
	);
	return { id: n.Id.slice(0, 12), created: true };
}

defineOp('docker.network.ensure', async ({ name }) => ({
	ok: true as const,
	...(await ensureNetwork(name))
}));
