// What a new container needs from its image: a free name, free host ports and named volumes for the
// ports and data directories the image's registry config declares.
import { track } from '#lib/loading.svelte.js';

/** "docker.io/library/postgres:18" → "postgres". */
export function imageRepo(image: string): string {
	const path = image.split('@')[0] ?? '';
	const colon = path.lastIndexOf(':');
	const name = colon > path.lastIndexOf('/') ? path.slice(0, colon) : path;
	const parts = name.split('/');
	if (parts.length > 1 && /[.:]/.test(parts[0] ?? '')) parts.shift();
	if (parts.length > 1 && parts[0] === 'library') parts.shift();
	return parts.join('/');
}

/** A suggestion replaces an untouched field only: empty, or still holding the previous suggestion. */
export const suggested = (current: string, last: string, next: string): string =>
	current.trim() === '' || current === last ? next : current;

export type ImageSuggestion = { name: string; ports: string; volumes: string };

/** Container name, free loopback ports and named volumes for an image. Existing volumes are never
 * suggested: another container's data directory would be reused silently. */
export function suggestFor(
	image: string,
	config: { ports: readonly { port: number; proto: 'tcp' | 'udp' }[]; volumes: readonly string[] },
	taken: {
		names: ReadonlySet<string>;
		volumes: ReadonlySet<string>;
		ports: ReadonlySet<number>;
	}
): ImageSuggestion {
	const free = (base: string, used: ReadonlySet<string>): string => {
		let name = base;
		for (let i = 2; used.has(name); i++) name = `${base}-${i}`;
		return name;
	};
	const short = (imageRepo(image).split('/').pop() ?? 'app').slice(0, 40);
	const name = free(short, taken.names);
	const usedPorts = new Set(taken.ports);
	const ports = config.ports.slice(0, 20).map(({ port, proto }) => {
		// ports below 1024 belong to the web server and system services: 80 → 8080
		let host = port < 1024 ? port + 8000 : port;
		while (usedPorts.has(host) && host < 65535) host++;
		usedPorts.add(host);
		return `${host}:${port}${proto === 'udp' ? '/udp' : ''}`;
	});
	const usedVolumes = new Set(taken.volumes);
	const volumes = config.volumes
		.filter((p) => p.startsWith('/'))
		.slice(0, 20)
		.map((path, _i, all) => {
			const leaf = (path.split('/').pop() ?? '').replace(/[^A-Za-z0-9_.-]/g, '') || 'data';
			const vol = free(`${name}-${all.length === 1 ? 'data' : leaf}`.slice(0, 60), usedVolumes);
			usedVolumes.add(vol);
			return `${vol}:${path}`;
		});
	return { name, ports: ports.join('\n'), volumes: volumes.join('\n') };
}

/** GET /api/docker/image-config: whether the image runs here and the values suggested for this server. */
export type ImageInfo = {
	supported: boolean;
	architectures: string[];
	/** Its default command is a bare shell: without a command the container ends at once. */
	shellOnly: boolean;
	suggestion: ImageSuggestion;
};
export type ImageInfoResult =
	{ ok: true; info: ImageInfo } | { ok: false; reason: 'not_found' | 'failed' };

export async function fetchImageInfo(image: string): Promise<ImageInfoResult> {
	try {
		const res = await track(fetch(`/api/docker/image-config?image=${encodeURIComponent(image)}`));
		if (res.ok) return { ok: true, info: (await res.json()) as ImageInfo };
		return { ok: false, reason: res.status === 404 ? 'not_found' : 'failed' };
	} catch {
		return { ok: false, reason: 'failed' };
	}
}
