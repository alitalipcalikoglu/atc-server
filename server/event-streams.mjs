// The live streams of open pages end only when the page goes. A stopping panel waited for them until
// its time was up: every restart with one page open took ten seconds longer, and the sites whose
// password the panel checks answered 502 meanwhile (atc-canli, 2026-12-26).

/** Keeps the open event streams; `end` cuts them, and the browser connects again by itself. */
export function eventStreams() {
	const open = new Set();
	return {
		/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
		watch(req, res) {
			if (!/\btext\/event-stream\b/.test(req.headers.accept ?? '')) return;
			open.add(res);
			res.once('close', () => open.delete(res));
		},
		end() {
			for (const res of open) res.destroy();
		}
	};
}
