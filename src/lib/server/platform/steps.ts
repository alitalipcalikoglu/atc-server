// A task of several steps that do not depend on each other (the hourly look at certificates,
// updates and backups). Each step caught its own error, or was never reached after one before it
// failed: a look that failed for weeks was a line in the log nobody read (audit 2026-12-23).
// Every step runs, and the task fails at its end with the names of the steps that did: the
// scheduler counts that, and tells after a few in a row (schedule-ledger.ts).
import { errMessage } from '#lib/shared/error-message.js';

export class StepsFailed extends Error {
	constructor(readonly failed: { step: string; error: string }[]) {
		super(failed.map((f) => `${f.step}: ${f.error}`).join('; '));
		this.name = 'StepsFailed';
	}
}

const reasonOf = (err: unknown): string => errMessage(err);

/**
 * Runs every step, also after one of them failed; rejects at the end when any did. `together`:
 * at the same time, for steps that only wait for others.
 */
export async function runSteps(
	steps: Record<string, () => unknown>,
	o: { together?: boolean } = {}
): Promise<void> {
	const failed: { step: string; error: string }[] = [];
	const run = async ([step, work]: [string, () => unknown]): Promise<void> => {
		try {
			await work();
		} catch (err) {
			failed.push({ step, error: reasonOf(err) });
		}
	};
	if (o.together) await Promise.all(Object.entries(steps).map(run));
	else for (const entry of Object.entries(steps)) await run(entry);
	if (failed.length) throw new StepsFailed(failed);
}

/** What was read, or an error that says it was not: "could not be read" fails its step too. */
export function readOr<T>(value: T | null | undefined, what: string): T {
	if (value === null || value === undefined) throw new Error(`${what} could not be read`);
	return value;
}
