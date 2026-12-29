// The ways into an app that do not go through its site: ports the server hands on by itself, and
// networks that give a container the server's address or one of its own.
import { z } from 'zod';
import { isLoopback } from '#lib/shared/node/loopback.js';

const resolved = z.object({
	services: z.record(
		z.string(),
		z.looseObject({
			network_mode: z.string().nullish(),
			networks: z.record(z.string(), z.unknown()).nullish(),
			ports: z
				.array(
					z.looseObject({
						target: z.number(),
						published: z.union([z.string(), z.number()]).optional(),
						host_ip: z.string().optional(),
						protocol: z.string().optional()
					})
				)
				.nullish()
		})
	),
	networks: z.record(z.string(), z.looseObject({ driver: z.string().optional() })).nullish()
});

/** What stands open, as `service:port`; `config`: the file as `docker compose config` resolves it. */
export function openDoors(config: string): string[] {
	const { services, networks } = resolved.parse(JSON.parse(config));
	const own = (name: string) => /^(host|macvlan|ipvlan)$/.test(networks?.[name]?.driver ?? '');
	return Object.entries(services).flatMap(([name, s]) => [
		...(s.network_mode === 'host' ? [`${name}: network_mode: host`] : []),
		...Object.keys(s.networks ?? {})
			.filter(own)
			.map((n) => `${name}: ${networks?.[n]?.driver}`),
		// a port without a number of its own gets a free one, open just the same
		...(s.ports ?? [])
			.filter((p) => (p.protocol ?? 'tcp') === 'tcp' && !isLoopback(p.host_ip ?? ''))
			.map((p) => `${name}:${p.published ?? p.target}`)
	]);
}
