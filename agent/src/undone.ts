// The way back of a change that failed. A step of it can fail too: the network cannot be made
// again, the old file cannot be copied back. Each op handled that in its own way, and most lost
// one of the two reasons: the caller heard "the change failed" while the server was left in a
// third state, or heard only of the way back and never why the change failed.
import { errMessage } from '../../src/lib/shared/error-message.ts';
import { AgentError } from '../../src/lib/shared/agent/protocol.ts';
import { cleanup } from './cancel.ts';

const text = (err: unknown): string => errMessage(err);

export type NotUndone = { what: string; error: string };

/**
 * The first failure, with what could not be put back after it by name: the message says both, and
 * `detail.notUndone` lists them for the panel.
 */
export function notUndone(
	first: unknown,
	left: readonly { what: string; err: unknown }[]
): AgentError {
	const list: NotUndone[] = left.map((l) => ({ what: l.what, error: text(l.err) }));
	const detail =
		first instanceof AgentError && typeof first.detail === 'object' && first.detail !== null
			? (first.detail as Record<string, unknown>)
			: {};
	return new AgentError(
		first instanceof AgentError ? first.code : 'exec_failed',
		`${text(first)}; and not put back: ${list.map((l) => `${l.what} (${l.error})`).join(', ')}`,
		{ ...detail, notUndone: list }
	);
}

/**
 * Runs every step of a way back, whatever the ones before it did, and gives the error to throw:
 * the first failure as it is when all of them worked, else that failure with what stayed undone.
 * Under `cleanup`: after a cancel no command starts any more, and each caller had to remember it.
 */
export async function undoAll(
	first: unknown,
	steps: readonly { what: string; run: () => Promise<unknown> }[]
): Promise<unknown> {
	const left: { what: string; err: unknown }[] = [];
	for (const s of steps) {
		try {
			await cleanup(s.run);
		} catch (err) {
			left.push({ what: s.what, err });
		}
	}
	return left.length ? notUndone(first, left) : first;
}
