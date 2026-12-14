// Pure helpers for the Docker pages: state tones, port and image formatting, dialog states.
import type { Tone } from '#lib/components/app/tone.js';

/** `name[:tag]` or `host[:port]/path[:tag][@digest]`, no spaces or shell characters. */
export const IMAGE_REF = /^[a-z0-9][A-Za-z0-9_.:/@-]{0,199}$/;

export const PRUNE_KINDS = ['images', 'containers', 'volumes'] as const;
export type PruneKind = (typeof PRUNE_KINDS)[number];

export type ContainerSummary = {
	id: string;
	name: string;
	image: string;
	state: string;
	status: string;
	managed: boolean;
	databaseId: string | null;
	ports: readonly { ip?: string | null; host: number | null; container: number; proto: string }[];
	stats: { cpuPct: number; memoryBytes: number } | null;
};
export type ImageSummary = {
	id: string;
	name: string;
	size: number;
	created: string;
	dangling: boolean;
	inUse: boolean;
};
export type VolumeSummary = {
	name: string;
	driver: string;
	mountpoint: string;
	inUse: boolean;
};

export type ActiveDocker =
	| null
	| { kind: 'restart' | 'stop' | 'start' | 'remove'; container: ContainerSummary }
	| { kind: 'pull' }
	| { kind: 'removeImage'; image: ImageSummary }
	| { kind: 'removeVolume'; volume: VolumeSummary }
	| { kind: 'prune' }
	| { kind: 'install' };

export type StateKey = 'running' | 'restarting' | 'paused' | 'created' | 'exited' | 'dead';

export function stateKey(state: string): StateKey {
	switch (state) {
		case 'running':
		case 'restarting':
		case 'paused':
		case 'created':
		case 'dead':
			return state;
		default:
			return 'exited';
	}
}

const tones: Record<StateKey, Tone> = {
	running: 'ok',
	restarting: 'warn',
	paused: 'warn',
	created: 'info',
	exited: 'muted',
	dead: 'err'
};
export const stateTone = (state: string): Tone => tones[stateKey(state)];

export const isRunning = (state: string): boolean => state === 'running' || state === 'restarting';

/** "5432→5432" per published port; ports with no host binding are left out. */
export function formatPorts(
	ports: readonly { host: number | null; container: number; proto: string }[]
): string[] {
	const seen = new Set<string>();
	for (const p of ports) {
		if (!p.host) continue;
		seen.add(`${p.host}→${p.container}${p.proto === 'udp' ? '/udp' : ''}`);
	}
	return [...seen];
}

/** Image shown in lists: its first tag, or the short id for an untagged one. */
export const imageName = (tags: readonly string[], id: string): string => tags[0] ?? id;

/** An image is in use when a container's image reference equals one of its tags or its id. */
export function imageInUse(
	image: { id: string; tags: readonly string[] },
	containers: readonly { image: string }[]
): boolean {
	return containers.some(
		(c) => image.tags.includes(c.image) || c.image === image.id || image.id.startsWith(c.image)
	);
}

/** Environment variable names only: values can hold secrets and never reach the page. */
export const envNames = (env: readonly string[]): string[] =>
	env.map((e) => e.slice(0, Math.max(e.indexOf('='), 0) || e.length));

export type PruneImpact = {
	images: { count: number; bytes: number };
	containers: { count: number; managed: number };
	volumes: { count: number };
};
