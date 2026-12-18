// Waiting for the panel to come back after it (or the whole server) restarts. "It went away" is
// not reliable to see: the proxy answers 502 while it shuts down, requests to a machine that is down
// hang instead of failing, and a fast reboot fits between two checks. The panel's own uptime is:
// a panel younger than the wait has restarted.

/** How long one health check may take before it counts as "not back yet". */
export const HEALTH_TIMEOUT_MS = 2500;

/** Whether a health answer comes from a panel that started after `since` (ms, browser clock). */
export function cameBack(
	answer: { ok: boolean; uptime?: unknown },
	since: number,
	now: number
): boolean {
	if (!answer.ok || typeof answer.uptime !== 'number') return false;
	// a second of slack for the rounding of uptime
	return answer.uptime * 1000 < now - since - 1000;
}

/** One health check: the parsed answer, or null when the panel does not answer in time. */
export async function readHealth(): Promise<{ ok: boolean; uptime?: unknown } | null> {
	try {
		const res = await fetch('/api/health', {
			cache: 'no-store',
			signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
		});
		if (!res.ok) return { ok: false };
		const body = (await res.json()) as { uptime?: unknown };
		return { ok: true, uptime: body.uptime };
	} catch {
		return null;
	}
}
