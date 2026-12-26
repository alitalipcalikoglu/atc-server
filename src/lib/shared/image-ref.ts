// The parts of an image reference (`registry/path:tag@digest`).

/** `ghcr.io:443/a/b:1.2@sha256:…` → `ghcr.io:443/a/b`: the reference without tag and digest. */
export function repoOf(ref: string): string {
	const bare = ref.split('@')[0] ?? ref;
	const colon = bare.lastIndexOf(':');
	return colon > bare.lastIndexOf('/') ? bare.slice(0, colon) : bare;
}

/** `docker.io/library/postgres:18` → `postgres`: without the registry either, to name it to people. */
export function shortName(ref: string): string {
	const parts = repoOf(ref).split('/');
	if (parts.length > 1 && /[.:]/.test(parts[0] ?? '')) parts.shift();
	if (parts.length > 1 && parts[0] === 'library') parts.shift();
	return parts.join('/');
}
