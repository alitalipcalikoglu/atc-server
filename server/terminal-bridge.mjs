// Browser ↔ agent bridge of one terminal WebSocket (server/index.mjs). Messages are JSON; terminal
// bytes travel base64 in `d`. Plain JS: it runs outside the Vite build.
import { CALL_TIMEOUT_MS } from './agent.mjs';
import { UNSURE_CLOSE } from './session-watch.mjs';

/**
 * Output the browser has not taken yet (`ws.bufferedAmount`). Past HIGH the agent's output is not
 * read any more (the agent then holds the shell, see agent/src/ops/terminal.ts) until it is below
 * LOW again. A browser that takes nothing for STALL_MS, or a backlog past MAX, ends the connection:
 * the shell stays and the page's reconnect gets its scrollback.
 */
export const WS_LIMITS = {
	high: 1024 * 1024,
	low: 256 * 1024,
	max: 8 * 1024 * 1024,
	stallMs: 60_000,
	checkMs: 100
};
/** The shell was continued from another tab or window. */
export const MOVED_CLOSE = { code: 4001, reason: 'continued elsewhere' };
/** Close code and reason of a connection whose browser took too long (1013: try again later). */
export const SLOW_CLIENT_CLOSE = { code: 1013, reason: 'terminal client too slow' };

/** The most bytes the reason of a WebSocket close may have (RFC 6455: 125 less the two of the code). */
const CLOSE_REASON_BYTES = 123;
/**
 * A message as the reason of a close: cut to the bytes that fit, never in the middle of a
 * character. Cut by characters, a long message that is not ASCII (an error in Turkish) was more
 * bytes than fit; `ws.close` threw, the browser was never told and the socket stayed open.
 * @param {string} message
 */
export function closeReason(message) {
	let out = '';
	let bytes = 0;
	for (const ch of String(message)) {
		bytes += Buffer.byteLength(ch);
		if (bytes > CLOSE_REASON_BYTES) break;
		out += ch;
	}
	return out;
}

/**
 * @param {import('ws').WebSocket} ws
 * @param {{ agent: ReturnType<typeof import('./agent.mjs').connectAgent>, resumeId: string | null,
 *   entry: { id: string | null, leftAt: number, end: () => void, drop?: () => void }, open: Set<unknown>,
 *   shellOf: (user: string) => Promise<Record<string, unknown>>,
 *   opened: (what: { user: string | null, container: string | null }) => Promise<{ username: string }>,
 *   mayResume: (id: string) => Promise<boolean>, limits?: typeof WS_LIMITS }} deps
 */
export function bridge(
	ws,
	{ agent, resumeId, entry, open, shellOf, opened, mayResume, limits = WS_LIMITS }
) {
	/**
	 * The shell this connection may write to. Null until it is allowed to: a shell asked for by its
	 * name is another account's until `mayResume` has said otherwise.
	 * @type {string | null}
	 */
	let sessionId = null;
	/**
	 * A shell on its way, by an `open` or by the name asked for: until it is there no message of the
	 * browser reaches any shell, and a second `open` gets no second one.
	 */
	let opening = resumeId !== null;
	const send = (o) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(o));
	entry.end = () => {
		send({ t: 'signedout' });
		ws.close(1008, 'signed out');
	};
	// nobody can say whether the sign-in still holds: no more input from here, the shell stays
	entry.drop = () => ws.close(UNSURE_CLOSE.code, UNSURE_CLOSE.reason);
	const fail = (m) => {
		send({ t: 'err', m });
		ws.close(1011, closeReason(m));
	};

	// while the output is paused the answers wait behind it: a key press does not time out sooner
	const slowOk = { timeoutMs: limits.stallMs + CALL_TIMEOUT_MS };

	// ---- output flow: never more than limits.max waiting for one browser ----
	let pausedAt = 0;
	let check;
	const unpause = () => {
		clearInterval(check);
		check = undefined;
		pausedAt = 0;
		agent.resume();
	};
	const tooSlow = () => {
		clearInterval(check);
		check = undefined;
		ws.close(SLOW_CLIENT_CLOSE.code, SLOW_CLIENT_CLOSE.reason);
	};
	const output = (d) => {
		if (ws.readyState !== ws.OPEN) return;
		send({ t: 'out', d });
		if (ws.bufferedAmount > limits.max) return tooSlow();
		if (pausedAt || ws.bufferedAmount <= limits.high) return;
		pausedAt = Date.now();
		agent.pause();
		check = setInterval(() => {
			if (ws.readyState !== ws.OPEN) return unpause();
			if (ws.bufferedAmount <= limits.low) return unpause();
			if (Date.now() - pausedAt > limits.stallMs) tooSlow();
		}, limits.checkMs);
	};

	const attach = async () => {
		entry.id = sessionId;
		// the page came back to a shell it had left
		for (const o of open) if (o !== entry && o.id === sessionId && o.leftAt) open.delete(o);
		send({ t: 'opened', id: sessionId });
		const { exitCode, moved } = await agent.call(
			'terminal.attach',
			{ id: sessionId },
			(ev, data) => {
				if (ev === 'log') output(data.data);
			},
			{ timeoutMs: 0 }
		);
		open.delete(entry);
		if (moved) {
			// the shell goes on in another tab or window: this one says so and stays as it is
			entry.id = null;
			send({ t: 'moved' });
			return ws.close(MOVED_CLOSE.code, MOVED_CLOSE.reason);
		}
		send({ t: 'exit', code: exitCode });
		ws.close(1000, 'exit');
	};
	agent.ready
		.then(async () => {
			if (resumeId) {
				// a shell another account opened, with all it printed: asked for by name, and noted
				const allowed = await mayResume(resumeId);
				// whoever asked is gone or signed out by now: nothing is taken over for them
				if (ws.readyState !== ws.OPEN) return;
				opening = false;
				if (!allowed) return send({ t: 'gone' });
				sessionId = resumeId;
				await attach().catch((e) => {
					if (e.code === 'not_found') {
						sessionId = null;
						entry.id = null;
						send({ t: 'gone' });
					} else fail(e.message);
				});
			}
		})
		.catch((e) => fail(`agent unavailable: ${e.message}`));
	ws.on('message', (raw) => {
		// a frame that was on its way when the connection was ended
		if (ws.readyState !== ws.OPEN) return;
		let m;
		try {
			m = JSON.parse(raw.toString());
		} catch {
			return;
		}
		(async () => {
			if (m.t === 'open') {
				if (sessionId || opening) return;
				opening = true;
				try {
					// noted before it starts: a shell the log does not know is not opened
					const { username } = await opened({
						user: m.user ?? null,
						container: m.container ?? null
					});
					const r = await agent.call('terminal.open', {
						cols: m.cols,
						rows: m.rows,
						by: username,
						...(m.cwd ? { cwd: m.cwd } : {}),
						...(m.user && !m.container ? await shellOf(m.user) : {}),
						...(m.user ? { user: m.user } : {}),
						...(m.container ? { container: m.container } : {})
					});
					sessionId = r.id;
				} finally {
					opening = false;
				}
				void attach().catch((e) => fail(e.message));
			} else if (m.t === 'in' && sessionId)
				await agent.call('terminal.input', { id: sessionId, data: m.d }, undefined, slowOk);
			else if (m.t === 'resize' && sessionId)
				await agent.call(
					'terminal.resize',
					{ id: sessionId, cols: m.cols, rows: m.rows },
					undefined,
					slowOk
				);
			else if (m.t === 'close' && sessionId)
				await agent.call('terminal.close', { id: sessionId }, undefined, slowOk);
		})().catch((e) => fail(e.message));
	});
	ws.on('close', () => {
		clearInterval(check);
		if (entry.id) entry.leftAt = Date.now();
		else open.delete(entry);
		agent.close();
	});
	ws.on('error', () => agent.close());
}
