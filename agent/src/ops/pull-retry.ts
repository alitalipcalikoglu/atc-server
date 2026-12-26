// A registry that does not serve an image just now is asked again: the same rule for a single image
// and for the images of a stack.

/**
 * What a registry or the line to it says of a trouble that passes. One such answer among the
 * hundreds of a pull ended the installation of an app (2026-12-25); what is there already is not
 * fetched again.
 */
export const PASSING =
	/retry-after|toomanyrequests|too many requests|\b(429|500|502|503|504)\b|timeout|timed out|connection (reset|refused)|unexpected EOF|temporary failure|no route to host/i;
export const pullPause = { ms: [3_000, 15_000] };
export const pullAgain = (wait: number): string =>
	`-- the registry did not serve it; tried again in ${wait / 1000} s`;
