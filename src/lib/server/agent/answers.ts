// Work that waited for the panel's start needs the agent, whose unit may still be getting ready then
// (it puts folders right before it listens). A push deploy a restart had cut was started at once,
// failed for "agent socket unavailable" and was gone from the queue (audit 2026-12-26).
import { fake } from '#lib/server/fake.js';
import { log } from '#lib/server/log.js';
import { agent } from './client.js';

const WAITS_MS = [500, 1000, 2000, 5000, 10_000, 30_000];

/** Ends when the agent answers, however long that takes. */
export async function agentAnswers(
	a: Pick<typeof agent, 'call'> = agent,
	waits: readonly number[] = WAITS_MS
): Promise<void> {
	if (fake()) return;
	for (let n = 0; ; n++) {
		const err: unknown = await a.call('agent.ping', {}, { timeoutMs: 5000 }).then(
			() => null,
			(e: unknown) => e ?? new Error('no answer')
		);
		if (err === null) return;
		if (n === waits.length)
			log.warn({ err }, 'the agent does not answer: queued work waits for it');
		await new Promise((r) => setTimeout(r, waits[Math.min(n, waits.length - 1)]).unref());
	}
}
