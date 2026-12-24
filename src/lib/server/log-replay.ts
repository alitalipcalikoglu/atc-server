// A live log that begins with its recent lines. The app log's stream sent only what was written
// after it opened: every reconnect (a tab that came back, a restart of the agent) lost the lines
// in between without a word, and the page went on as if it had them all (audit 2026-12-23). As
// the container log does, the stream sends the end of the log first on every connection, and the
// page starts its list over with it.

type Line = { stream: string; line: string; at: string };

/**
 * Sends the recent lines, then follows. Returns the stop function; a stream stopped while the
 * recent lines were still being read never starts to follow.
 */
export function replayThenFollow(
	recent: () => Promise<{ out: string[]; err: string[] }>,
	send: (line: Line) => void,
	follow: () => () => void
): () => void {
	let stopped = false;
	let stop = (): void => {};
	void recent()
		// not read: the stream still follows, from here on
		.catch(() => ({ out: [] as string[], err: [] as string[] }))
		.then((tail) => {
			if (stopped) return;
			const at = new Date().toISOString();
			for (const line of tail.out) send({ stream: 'out', line, at });
			for (const line of tail.err) send({ stream: 'err', line, at });
			stop = follow();
		});
	return () => {
		stopped = true;
		stop();
	};
}
