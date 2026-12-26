// What kind of failure an error is, for the answers that must say it with a status: the REST API
// and the panel's own endpoints. Read from the error itself, never from its text: the API answered
// busy, a conflict and an agent that is down all alike, with 400 or 500 (audit 2026-12-23).
import { error } from '@sveltejs/kit';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { BUSY_RETRY_SECONDS, isBusy } from '#lib/server/platform/busy.js';
import { JobConflictError } from '#lib/server/platform/jobs.js';
import { errText } from '#lib/server/platform/error-text.js';

export type FailureReason = 'busy' | 'conflict' | 'unreachable' | 'timeout' | 'not_found';

export const FAILURE_STATUS: Record<FailureReason, number> = {
	busy: 503,
	conflict: 409,
	unreachable: 502,
	timeout: 504,
	not_found: 404
};

/** The agent could not be asked at all: its socket is not there or the connection broke. */
export const isAgentDown = (err: unknown): boolean =>
	err instanceof AgentError &&
	(err.detail as { unreachable?: unknown } | null)?.unreachable === true;

export function failureReason(err: unknown): FailureReason | null {
	if (isBusy(err)) return 'busy';
	if (err instanceof JobConflictError) return 'conflict';
	if (isAgentDown(err)) return 'unreachable';
	if (!(err instanceof AgentError)) return null;
	if (err.code === 'conflict') return 'conflict';
	if (err.code === 'timeout') return 'timeout';
	if (err.code === 'not_found') return 'not_found';
	return null;
}

/** The headers that go with a reason: when to ask again, for the one that passes. */
export const failureHeaders = (reason: FailureReason | null): Record<string, string> =>
	reason === 'busy' ? { 'Retry-After': String(BUSY_RETRY_SECONDS) } : {};

/**
 * Ends an endpoint of the panel whose question to the agent failed, with the status of the reason:
 * not there 404, busy 503 with Retry-After (the hook's answer for a busy error), in the way 409,
 * no answer in time 504, and 502 (or `fallback`) for the rest: the agent is down or what it asked
 * failed.
 */
export function agentFailure(err: unknown, message?: string, fallback = 502): never {
	if (isBusy(err)) throw err;
	const reason = failureReason(err);
	// said in the reader's language: these answers are shown in the page as they are, and the
	// agent's own English words were what the page showed (audit 2026-12-23)
	error(reason ? FAILURE_STATUS[reason] : fallback, { message: message ?? errText(err) });
}
