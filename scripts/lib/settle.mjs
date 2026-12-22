// How long an idle measurement waits for the services it measures to settle after their start:
// their first minute (modules loaded, first checks, caches filled) is not idle, and a quiet window
// that begins right after an install measured it as if it were (CI's load job, 1.49.0 and 1.52.0).
export const SETTLE_SECONDS = 60;

/** Seconds to wait so that each service, `ages` seconds after its start, is `settle` old. */
export const settleWait = (ages, settle = SETTLE_SECONDS) =>
	Math.max(0, ...ages.map((age) => Math.ceil(settle - age)));
