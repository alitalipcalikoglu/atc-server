// Shared plumbing of the audited form actions (docker, databases): the outcome shape the
// FormDialog/enhance wrappers read, one `guarded` wrapper that audits success and failure, and a
// job starter that maps a running duplicate to a message.
import type { RequestEvent } from '@sveltejs/kit';
import { audit } from '#lib/server/audit.js';
import { JobConflictError, type Job } from '#lib/server/jobs.js';

export type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| { kind: string; ok: false; error: string; fieldErrors?: Record<string, string> };

export const errMessage = (err: unknown): string =>
	err instanceof Error ? err.message : String(err);

export const invalid = (
	kind: string,
	error: string,
	fieldErrors: Record<string, string> = {}
): Outcome => ({ kind, ok: false, error, fieldErrors });

/** Runs `work`, audits `<area>.<kind>` (or `.failed`) and returns the outcome. */
export async function guarded(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	area: string,
	kind: string,
	target: string,
	work: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void,
	detail?: Record<string, unknown>
): Promise<Outcome> {
	const actor = event.locals.user!.username;
	try {
		const extra = (await work()) ?? {};
		audit(actor, `${area}.${kind}`, target, detail, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		audit(
			actor,
			`${area}.${kind}.failed`,
			target,
			{ ...detail, error: errMessage(err) },
			event.getClientAddress()
		);
		return { kind, ok: false, error: errMessage(err) };
	}
}

/** Notes something that was read out of the server: a download, an export. */
export const auditRead = (
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	action: string,
	target?: string
): void => audit(event.locals.user!.username, action, target, undefined, event.getClientAddress());

/** Starts a job, audits it and returns its id; a job of the same kind already running is an error. */
export function startAudited(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	area: string,
	kind: string,
	target: string,
	start: () => Job,
	runningMessage: string,
	extra: Record<string, unknown> = {}
): Outcome {
	try {
		const job = start();
		audit(
			event.locals.user!.username,
			`${area}.${kind}`,
			target,
			{ job: job.id },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id, ...extra };
	} catch (err) {
		if (err instanceof JobConflictError) return { kind, ok: false, error: runningMessage };
		return { kind, ok: false, error: errMessage(err) };
	}
}
