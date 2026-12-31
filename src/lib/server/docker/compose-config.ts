// What `docker compose config` says of a file: images, copies and pull rules, as compose reads them.

/**
 * The image of each service as compose resolved the file (`docker compose config --format json`):
 * anchors, `extends`, quotes and variables as compose itself reads them.
 */
export function resolvedImages(config: string): Record<string, string | null> {
	const parsed = JSON.parse(config) as { services?: Record<string, { image?: unknown }> };
	return Object.fromEntries(
		Object.entries(parsed.services ?? {}).map(([name, s]) => [
			name,
			typeof s.image === 'string' ? s.image : null
		])
	);
}

/** How many containers `up` makes for each service of a resolved file. */
export function serviceCopies(config: string): Map<string, number> {
	const parsed = JSON.parse(config) as {
		services?: Record<
			string,
			{ scale?: unknown; deploy?: { replicas?: unknown }; provider?: unknown }
		>;
	};
	const number = (v: unknown): number | null => (typeof v === 'number' ? v : null);
	return new Map(
		Object.entries(parsed.services ?? {})
			// (a `provider` service is run by a program of its own and has no container)
			.filter(([, s]) => !s.provider)
			.map(([name, s]) => [name, number(s.scale) ?? number(s.deploy?.replicas) ?? 1])
	);
}

/** The services of a resolved file whose tag is asked for at the registry (or built) at each start. */
export function pullsAnew(config: string): Set<string> {
	const parsed = JSON.parse(config) as { services?: Record<string, { pull_policy?: unknown }> };
	const stays = [undefined, 'missing', 'if_not_present', 'never'] as unknown[];
	return new Set(
		Object.entries(parsed.services ?? {})
			.filter(([, s]) => !stays.includes(s.pull_policy))
			.map(([name]) => name)
	);
}

/**
 * The services of a resolved file that do not run their pin. The line reader of
 * `pinImages` can miss a way of writing YAML; what compose resolves is what will run, so a pinned
 * file is checked against it before anything is made from it.
 */
export const notPinned = (
	resolved: Readonly<Record<string, string | null>>,
	pins: Readonly<Record<string, string>>
): string[] =>
	Object.entries(pins)
		.filter(([service, pin]) => pin && service in resolved && resolved[service] !== pin)
		.map(([service]) => service);
