// Browser side of the terminal bridge in server/index.mjs: one WebSocket per shell, JSON frames,
// terminal bytes as base64. Reactive status for the page; raw bytes go straight to xterm.
export type TerminalStatus =
	| 'idle'
	| 'connecting'
	| 'open'
	| 'closed'
	| 'error'
	| 'exit'
	| 'gone'
	/** The shell goes on in another tab or window. */
	| 'moved';

type Frame =
	| { t: 'opened'; id: string }
	| { t: 'out'; d: string }
	| { t: 'exit'; code: number }
	| { t: 'gone' }
	| { t: 'moved' }
	| { t: 'signedout' }
	| { t: 'err'; m: string };

const encoder = new TextEncoder();

export function toBase64(text: string): string {
	let bin = '';
	for (const byte of encoder.encode(text)) bin += String.fromCharCode(byte);
	return btoa(bin);
}

export function fromBase64(b64: string): Uint8Array {
	return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export function terminalSocketUrl(location: { protocol: string; host: string }): string {
	return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/terminal`;
}

/** What a mounted `TerminalPane` lets its parent do; handed over once through `onready`. */
export interface TerminalPaneApi {
	write(bytes: Uint8Array | string): void;
	size(): { cols: number; rows: number };
	reset(): void;
	focus(): void;
}

/** What a new shell runs as and where. */
export type ShellTarget = { user?: string; container?: string; cwd?: string };

export class TerminalClient {
	status = $state<TerminalStatus>('idle');
	sessionId = $state<string | null>(null);
	exitCode = $state<number | null>(null);
	error = $state<string | null>(null);
	#ws: WebSocket | null = null;
	/** Where the output goes; set once the terminal is on the screen. */
	pane: TerminalPaneApi | null = null;
	/** A shell is open or being opened. */
	readonly active = $derived(this.status === 'open' || this.status === 'connecting');

	/** A shell to open instead when the one being resumed has ended meanwhile. */
	#instead: ShellTarget | null = null;

	/**
	 * Opens a new shell on a clean screen, or continues `resume`. With `orNew`, a resumed shell
	 * that ended between the list and the attach (it was the newest one a moment ago) gives way to
	 * a new shell instead of an empty screen. `take`: the shell is another account's.
	 */
	start(opts: ShellTarget, resume?: string, orNew = false, take = false): void {
		if (!this.pane) return;
		this.pane.reset();
		this.#instead = resume && orNew ? opts : null;
		this.connect(this.pane.size(), resume, resume ? {} : opts, take);
		this.pane.focus();
	}

	/** Opens a new shell (as `user`, root by default, or inside `container`), or resumes `resume`. */
	connect(
		size: { cols: number; rows: number },
		resume?: string,
		opts: ShellTarget = {},
		take = false
	): void {
		this.disconnect();
		this.status = 'connecting';
		this.error = null;
		this.exitCode = null;
		this.sessionId = resume ?? null;
		const url =
			terminalSocketUrl(window.location) +
			(resume ? `?session=${encodeURIComponent(resume)}${take ? '&take=1' : ''}` : '');
		const ws = new WebSocket(url);
		this.#ws = ws;
		ws.onopen = () => {
			if (!resume)
				ws.send(
					JSON.stringify({
						t: 'open',
						cols: size.cols,
						rows: size.rows,
						...(opts.user ? { user: opts.user } : {}),
						...(opts.container ? { container: opts.container } : {}),
						...(opts.cwd ? { cwd: opts.cwd } : {})
					})
				);
		};
		// Events of a socket that `connect()` has since replaced belong to the old shell: ignore
		// them. (A late close used to null the new socket, so the next "new session" could not
		// detach the previous shell and it stayed "open elsewhere" until the page unloaded.)
		ws.onmessage = (ev) => {
			if (this.#ws !== ws) return;
			let frame: Frame;
			try {
				frame = JSON.parse(String(ev.data)) as Frame;
			} catch {
				return; // no frame of the panel's (a proxy in between)
			}
			if (frame.t === 'out') this.pane?.write(fromBase64(frame.d));
			else if (frame.t === 'opened') {
				this.sessionId = frame.id;
				this.status = 'open';
				if (resume) this.resize(size.cols, size.rows);
			} else if (frame.t === 'exit') {
				this.exitCode = frame.code;
				this.status = 'exit';
			} else if (frame.t === 'signedout') {
				// leads to the sign-in page, and back here afterwards
				window.location.reload();
			} else if (frame.t === 'moved') {
				// the shell is not ended and not this tab's any more
				this.status = 'moved';
				this.sessionId = null;
			} else if (frame.t === 'gone') {
				const instead = this.#instead;
				this.#instead = null;
				if (instead) {
					this.start(instead);
					return;
				}
				this.status = 'gone';
				this.sessionId = null;
			} else {
				this.error = frame.m;
				this.status = 'error';
			}
		};
		ws.onclose = () => {
			if (this.#ws !== ws) return;
			if (this.status === 'open' || this.status === 'connecting') this.status = 'closed';
			this.#ws = null;
		};
		ws.onerror = () => {
			if (this.#ws !== ws) return;
			if (this.status === 'connecting') {
				this.status = 'error';
				// no word of the server's: the page says that it could not be reached
				this.error = null;
			}
		};
	}

	input(text: string): void {
		this.#send({ t: 'in', d: toBase64(text) });
	}

	resize(cols: number, rows: number): void {
		this.#send({ t: 'resize', cols, rows });
	}

	/** Terminates the shell on the server, then drops the socket. */
	close(): void {
		this.#send({ t: 'close' });
		this.status = 'closed';
		this.sessionId = null;
		this.disconnect();
	}

	/** Drops the socket but leaves the shell running for a later resume. */
	disconnect(): void {
		const ws = this.#ws;
		this.#ws = null;
		if (ws && ws.readyState <= WebSocket.OPEN) ws.close(1000, 'leave');
	}

	#send(frame: Record<string, unknown>): void {
		if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(frame));
	}
}
