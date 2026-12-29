// Images on this server: bringing one, and naming the one a container runs already.
import { agent, type AgentLike } from '#lib/server/agent/client.js';

/** A download may take hours on a slow line; only one that says nothing for this long is ended. */
const PULL_IDLE_MS = 30 * 60_000;
type Progress = { id?: string; status: string; current?: number; total?: number };

/** Brings an image, each new step of it said once. */
export async function bringPublicImage(
	image: string,
	emit: (line: string) => void,
	{ signal, via = agent }: { signal?: AbortSignal; via?: AgentLike } = {}
): Promise<{ ok: true; image: string }> {
	let last = '';
	return via.call(
		'docker.image.pull',
		{ image },
		{
			idleMs: PULL_IDLE_MS,
			signal,
			onEvent: (event, data) => {
				if (event !== 'progress') return;
				const p = data as Progress;
				const share = p.total ? ` ${Math.round(((p.current ?? 0) / p.total) * 100)}%` : '';
				const line = p.id ? `${p.id}: ${p.status}${share}` : p.status;
				if (line !== last) emit(line);
				last = line;
			}
		}
	);
}

/**
 * What to make a container from that is to go on with the image it runs. A tag may name a newer one
 * by now (pulled for something else): then it is the id, and a line says so; otherwise the tag.
 */
export async function imageAsRun(
	image: string,
	runs: string | undefined,
	emit: (line: string) => void,
	via: AgentLike = agent
): Promise<string> {
	if (!runs) return image;
	const tagged = await via
		.call('docker.image.config', { image, local: true }, { timeoutMs: 20_000 })
		.then(
			(c) => c.id ?? null,
			() => null
		);
	if (tagged === runs) return image;
	emit(`-- ${image} names another image by now; the one in use stays`);
	return runs;
}
