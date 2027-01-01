// What a failed action says to the person who started it. The agent and the network answer in English
// words meant for the log; the page gets a sentence in its language, with that answer after it when
// it tells more (a path, the output of a tool).
import * as m from '#lib/paraglide/messages.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { errMessage } from '#lib/shared/error-message.js';

/** What the agent could not put back after a change that failed (`agent/src/undone.ts`). */
export function notUndoneOf(err: unknown): { what: string; error: string }[] {
	const list =
		err instanceof AgentError && typeof err.detail === 'object' && err.detail !== null
			? (err.detail as { notUndone?: unknown }).notUndone
			: null;
	return Array.isArray(list)
		? list.flatMap((l: unknown) => {
				const o = l as { what?: unknown; error?: unknown } | null;
				return typeof o?.what === 'string'
					? [{ what: o.what, error: typeof o.error === 'string' ? o.error : '' }]
					: [];
			})
		: [];
}

/** For the page. A reason the panel worded itself is shown as it is. */
export function errText(err: unknown): string {
	const detail = errMessage(err);
	if (/\bENAMETOOLONG\b/.test(detail)) return m.agent_error_name_long();
	if (err instanceof AgentError) {
		// a change whose way back failed too: what was left is said in a sentence of its own
		const left = notUndoneOf(err);
		if (left.length)
			return m.agent_error_not_undone({
				detail: detail.split('; and not put back: ')[0] ?? detail,
				left: left.map((l) => `${l.what} (${l.error})`).join('; ')
			});
		switch (err.code) {
			case 'timeout':
				return m.agent_error_timeout();
			case 'cancelled':
				return m.agent_error_cancelled();
			case 'not_found':
				return m.agent_error_not_found({ detail });
			case 'forbidden':
				return m.agent_error_forbidden({ detail });
			case 'internal':
				return /^agent (?:connection closed|socket unavailable)/.test(detail)
					? m.agent_error_unreachable()
					: m.agent_error_internal({ detail });
			case 'conflict': {
				if ((err.detail as { reason?: unknown } | undefined)?.reason === 'auto_remove')
					return m.docker_error_auto_remove();
				const there = /^(.*?):? already exists$/.exec(detail);
				return there ? m.agent_error_exists({ name: there[1] }) : detail;
			}
			default:
				// busy is worded by the client; the rest is the answer of a tool or of a check
				return detail;
		}
	}
	// fetch: "fetch failed", the reason in its cause
	if (err instanceof TypeError && /^(?:fetch failed|Failed to fetch)$/.test(detail))
		return m.network_error({ detail: err.cause instanceof Error ? err.cause.message : detail });
	if (err instanceof Error && err.name === 'TimeoutError') return m.network_timeout();
	const host = /^cannot resolve (\S+)$/.exec(detail);
	return host ? m.network_unknown_name({ host: host[1] }) : detail;
}
