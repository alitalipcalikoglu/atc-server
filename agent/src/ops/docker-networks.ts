// Networks. Part of docker.ts, which everything imports.
import type { OpResult } from '../../../src/lib/shared/agent/ops.ts';
import { AgentError } from '../../../src/lib/shared/agent/protocol.ts';
import { defineOp } from './registry.ts';
import { json, api, MANAGED_LABEL, DEFAULT_NETWORK } from './docker-engine.ts';
import { log } from '../log.ts';

// ---- networks ----------------------------------------------------------------------------------
type RawNetwork = {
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
	Containers?: Record<string, { Name: string }> | null;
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
const BUILTIN_NETWORKS = new Set(['bridge', 'host', 'none']);

defineOp('docker.networks', async ({ containers }) => {
	const list = json<RawNetwork[]>(await api('GET', '/networks'));
	// the list call leaves Containers empty; one inspect per network fills it, all at once, and
	// only when the caller shows the attached containers (a name picker does not)
	const full = containers
		? await Promise.all(
				list.map((n) =>
					api('GET', `/networks/${n.Id}`)
						.then((r) => json<RawNetwork>(r))
						.catch(() => n)
				)
			)
		: list;
	const networks: OpResult<'docker.networks'>['networks'] = list.map((n, i) => ({
		id: n.Id.slice(0, 12),
		name: n.Name,
		driver: n.Driver,
		scope: n.Scope,
		internal: n.Internal ?? false,
		subnet: n.IPAM?.Config?.[0]?.Subnet ?? null,
		containers: Object.values(full[i]?.Containers ?? {}).map((c) => c.Name),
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
	if (Object.keys(full.Containers ?? {}).length > 0)
		throw new AgentError('conflict', `${name} has containers attached`);
	// the new name must be free before the old network goes, or the rename loses the network
	if (target !== name) {
		const taken = await api('GET', `/networks/${encodeURIComponent(target)}`).then(
			() => true,
			() => false
		);
		if (taken) throw new AgentError('conflict', `${target} already exists`);
	}
	await api('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, 60_000);
	try {
		const n = json<{ Id: string }>(
			await api('POST', '/networks/create', {
				Name: target,
				Driver: full.Driver || 'bridge',
				Internal: internal,
				CheckDuplicate: true,
				Options: { 'com.docker.network.bridge.host_binding_ipv4': '127.0.0.1' },
				Labels: { ...(full.Labels ?? {}), [MANAGED_LABEL]: 'true' }
			})
		);
		return { ok: true as const, id: n.Id.slice(0, 12) };
	} catch (e) {
		// the old network is gone and the new one was refused: the old one comes back as it was,
		// so a failed change never loses the network
		await api('POST', '/networks/create', networkAgain(full)).catch((err: unknown) =>
			log.error({ err, network: name }, 'docker: the network could not be made again')
		);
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
