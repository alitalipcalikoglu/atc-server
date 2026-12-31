// Taking a container away, the same way wherever it is done.
import type { AgentLike } from '#lib/server/agent/client.js';

/** A stop has a minute, so that a database closes its files; the engine may need longer to answer. */
const STOP_SEC = 60;
const STOP_MS = 180_000;

/**
 * Stops a container, then removes it. What failed is thrown, the engine's own error: whether a
 * container that is not there, or any failure, matters is for the caller to say. With `onStopFailed`
 * a stop that failed goes there instead, and the removal is still tried.
 */
export async function stopAndRemove(
	a: Pick<AgentLike, 'call'>,
	id: string,
	onStopFailed?: (e: unknown) => void
): Promise<void> {
	const stop = a.call(
		'docker.container.action',
		{ id, action: 'stop', timeoutSec: STOP_SEC },
		{ timeoutMs: STOP_MS }
	);
	await (onStopFailed ? stop.catch(onStopFailed) : stop);
	await a.call(
		'docker.container.action',
		{ id, action: 'remove', timeoutSec: STOP_SEC },
		{ timeoutMs: STOP_MS }
	);
}
