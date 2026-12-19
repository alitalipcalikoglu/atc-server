// Ops that change one container, compose stack, pm2 app or systemd unit. Two at once on the same one
// fight (a stop under a restart, a delete under a start, two `compose up`): while one runs, a second
// on that resource is refused with `conflict` and the resource's name, never queued behind it.
const held = new Set<string>();

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const unit = (name: string): string => name.replace(/\.service$/, '');

/** The resources an op changes; none for reads and for ops that change nothing named. */
export function resourcesOf(op: string, params: unknown): string[] {
	const p = (params ?? {}) as Record<string, unknown>;
	let key: string | null = null;
	switch (op) {
		case 'docker.container.action':
			key = str(p.id) && `container:${str(p.id)}`;
			break;
		case 'docker.container.create':
			key = str(p.name) && `container:${str(p.name)}`;
			break;
		case 'docker.compose':
			key = str(p.project) && `stack:${str(p.project)}`;
			break;
		case 'pm2.start':
		case 'pm2.action':
			key = str(p.name) && `pm2:${str(p.name)}`;
			break;
		case 'service.action': {
			const name = str(p.name);
			key = name && `service:${unit(name)}`;
			break;
		}
	}
	return key ? [key] : [];
}

/** Holds the resources until the returned release is called; the one already held otherwise. */
export function claimResources(keys: readonly string[]): (() => void) | { busy: string } {
	const busy = keys.find((k) => held.has(k));
	if (busy) return { busy };
	for (const k of keys) held.add(k);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		for (const k of keys) held.delete(k);
	};
}
