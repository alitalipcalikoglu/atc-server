// Shared plumbing of the audited form actions (docker, databases): the outcome shape the
// FormDialog/enhance wrappers read, one `guarded` wrapper that audits success and failure, and a
// job starter that maps a running duplicate to a message.
import { signedIn } from '#lib/server/auth/signed-in.js';
import { errText } from '#lib/server/platform/error-text.js';
import { errMessage } from '#lib/shared/error-message.js';
import type { RequestEvent } from '@sveltejs/kit';
import { audit } from '#lib/server/platform/audit.js';
import { JobConflictError, type Job } from '#lib/server/platform/jobs.js';
import { failureReason, type FailureReason } from '#lib/server/platform/failure.js';
import { log } from '#lib/server/log.js';
import { needOpen } from '#lib/server/platform/new-work.js';
import * as m from '#lib/paraglide/messages.js';

export type Outcome =
	| { kind: string; ok: true; [key: string]: unknown }
	| {
			kind: string;
			ok: false;
			error: string;
			fieldErrors?: Record<string, string>;
			/** The work that would be cut, in words: asked again with `force`, it is. */
			running?: string;
			/** What kind of failure it was, when the error says: the API answers with its status. */
			reason?: FailureReason;
	  };

type Refused = Extract<Outcome, { ok: false }>;

/** `reason`, when the error has one. */
const reasonOf = (err: unknown): { reason?: FailureReason } => {
	const reason = failureReason(err);
	return reason ? { reason } : {};
};

export const invalid = (
	kind: string,
	error: string,
	fieldErrors: Record<string, string> = {}
): Refused => ({ kind, ok: false, error, fieldErrors });

/** An action refused for a reason the API answers with its own status. */
export const refusedAs = (reason: FailureReason, kind: string, error: string): Refused => ({
	kind,
	ok: false,
	error,
	reason
});

/** What an area says of its own errors, with the fields they belong to; null: the general text. */
export type Explain = (
	err: unknown
) => { error: string; fieldErrors?: Record<string, string> } | null;

/**
 * Runs `work`, audits `<area>.<kind>` (or `.failed`) and returns the outcome. The one place that
 * does: apps, sites and Git accounts had a copy each that left the reason out, and the API answered
 * 400 where it promises 409, 502, 503 or 504.
 * `target`: a function when only the work knows it (what a create made).
 * `recorded`: what the audit log says of an error whose own text is only for the person.
 */
export async function guarded(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	area: string,
	kind: string,
	target: string | (() => string),
	work: () => Promise<Record<string, unknown> | void> | Record<string, unknown> | void,
	detail?: Record<string, unknown>,
	explain?: Explain,
	recorded: (err: unknown) => string = errMessage
): Promise<Outcome> {
	const actor = signedIn(event).username;
	const of = () => (typeof target === 'string' ? target : target());
	try {
		// an update is stopped, forgotten or looked at while it runs
		if (area !== 'update') needOpen();
		const extra = (await work()) ?? {};
		audit(actor, `${area}.${kind}`, of(), detail, event.getClientAddress());
		return { kind, ok: true, ...extra };
	} catch (err) {
		audit(
			actor,
			`${area}.${kind}.failed`,
			of(),
			{ ...detail, error: recorded(err) },
			event.getClientAddress()
		);
		return {
			kind,
			ok: false,
			...(explain?.(err) ?? { error: errText(err) }),
			...reasonOf(err)
		};
	}
}

/**
 * `guarded` for an endpoint that answers by itself (an upload, a call from a dialog): audits
 * `action` with the detail `work` returns, or `<action>.failed` with the reason, and lets the
 * error through for the endpoint's own status. A change that failed there left no line in the
 * audit log, while the same change from a form did.
 */
export async function auditedApi<T>(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	action: string,
	target: string | undefined,
	work: () => Promise<{ answer: T; detail?: Record<string, unknown> }>
): Promise<T> {
	const actor = event.locals.user?.username ?? 'admin';
	try {
		const { answer, detail } = await work();
		audit(actor, action, target, detail, event.getClientAddress());
		return answer;
	} catch (err) {
		audit(actor, `${action}.failed`, target, { error: errMessage(err) }, event.getClientAddress());
		throw err;
	}
}

/** Notes something that was read out of the server: a download, an export. */
export const auditRead = (
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	action: string,
	target?: string
): void => audit(signedIn(event).username, action, target, undefined, event.getClientAddress());

/** Starts a job, audits it and returns its id; a job of the same kind already running is an error. */
export function startAudited(
	event: Pick<RequestEvent, 'locals' | 'getClientAddress'>,
	area: string,
	kind: string,
	target: string,
	start: () => Job,
	runningMessage: string,
	extra: Record<string, unknown> = {},
	/** What the audit log says besides the job. */
	detail: Record<string, unknown> = {}
): Outcome {
	try {
		const job = start();
		audit(
			signedIn(event).username,
			`${area}.${kind}`,
			target,
			{ job: job.id, ...detail },
			event.getClientAddress()
		);
		return { kind, ok: true, jobId: job.id, ...extra };
	} catch (err) {
		if (err instanceof JobConflictError)
			return { kind, ok: false, error: runningMessage, reason: 'conflict' };
		return { kind, ok: false, error: errText(err), ...reasonOf(err) };
	}
}

/** A read an action makes before it acts stayed without an answer. */
export class UnreadError extends Error {}

/**
 * What an action reads before it acts: the list its target is looked up in, the state it checks.
 * No answer is not "not there": before, a timeout read "the item was not found", "this user no
 * longer exists" or "fail2ban is not installed". The action ends with the true
 * reason (`readingFirst`), which is logged here, once.
 */
export const preRead = <T>(what: string, work: Promise<T>): Promise<T> =>
	work.catch((err: unknown) => {
		log.warn({ what, err: errMessage(err) }, 'an action could not read the state it checks');
		throw new UnreadError(m.action_unread({ reason: errText(err) }), { cause: err });
	});

const unread = (kind: string, err: UnreadError): Refused => ({
	...invalid(kind, err.message),
	...reasonOf(err.cause)
});

/**
 * Null when what an action needs (Docker, restic) is there; `missing` when it is not. No answer is
 * neither: before, a backup asked for while the agent was starting again read "install restic
 * first".
 */
export async function lacking(
	what: string,
	there: Promise<boolean>,
	missing: Refused
): Promise<Refused | null> {
	try {
		return (await preRead(what, there)) ? null : missing;
	} catch (err) {
		if (err instanceof UnreadError) return unread(missing.kind, err);
		throw err;
	}
}

/** An action whose `preRead`s end it, unanswered, with what could not be read. */
export const readingFirst =
	<E>(kind: string, act: (event: E) => Promise<Outcome>) =>
	async (event: E): Promise<Outcome> => {
		try {
			return await act(event);
		} catch (err) {
			if (err instanceof UnreadError) return unread(kind, err);
			throw err;
		}
	};
