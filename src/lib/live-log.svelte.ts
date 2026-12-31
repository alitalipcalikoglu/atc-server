// Logs that follow their source over an event stream, on `LiveLines`: the app log, the container log
// and the journal (`LiveLog`), and the output of a background job (`JobStream`). Reading a frame,
// what a new connection does to the lines and how the end is told is written here alone.
import { untrack } from 'svelte';
import type { FollowEnd } from '#lib/server/agent/stream.js';
import type { LogRow } from '#lib/services.js';
import { jobsTray } from '#lib/jobs-tray.svelte.js';
import { live } from '#lib/live.svelte.js';
import { LiveLines } from '#lib/live-lines.svelte.js';
import * as m from '#lib/paraglide/messages.js';
import { createSseClient } from '#lib/sse-client.svelte.js';

/** The browser keeps this many lines of a log; older ones scroll away. */
export const LOG_LINES = 2000;

/**
 * A connection open this long without an end is a source that is followed again. The end of one that
 * fails comes at once: an error taken away at the opening would blink at every try.
 */
export const SETTLED_MS = 3000;

/** What a frame says; undefined for a malformed one, which is skipped. */
function said<T>(data: string): T | undefined {
	try {
		return JSON.parse(data) as T;
	} catch {
		return undefined;
	}
}

export class LiveLog<Row> extends LiveLines<Row> {
	/** Why the source could not be followed; null while it can. */
	failed = $state<string | null>(null);
	readonly #sse = createSseClient();
	#count = 0;

	/** The same in words, for the page; undefined while there is nothing to say. */
	get problem(): string | undefined {
		return this.live && this.failed !== null
			? m.log_follow_failed({ reason: this.failed })
			: undefined;
	}
	get connected(): boolean {
		return this.#sse.connected;
	}

	/** The key of the next row. */
	nextId = (): number => this.#count++;

	/**
	 * Follows `url` while the switch is on; called in an effect, whose cleanup it returns. `event`
	 * carries one line. `replays`: the stream sends its recent lines again on every connection, so
	 * nothing written meanwhile is missing and nothing is shown twice.
	 */
	follow<T>(
		url: () => string,
		event: string,
		toRow: (line: T) => Row,
		{ replays }: { replays: boolean }
	): (() => void) | undefined {
		if (!this.live) return undefined;
		untrack(() => (this.failed = null));
		let settled: ReturnType<typeof setTimeout> | undefined;
		const stop = this.#sse.start(url, {
			onopen: () => {
				if (replays) this.renew();
				clearTimeout(settled);
				settled = setTimeout(() => {
					if (this.connected) this.failed = null;
				}, SETTLED_MS);
			},
			events: {
				[event]: (data) => {
					const line = said<T>(data);
					if (line !== undefined) this.add(toRow(line));
				},
				// the client goes on trying: a source that was started again is followed again
				end: (data) => {
					clearTimeout(settled);
					const end = said<FollowEnd>(data);
					this.failed = end?.reason === 'failed' ? (end.message ?? null) : null;
				}
			}
		});
		return () => {
			clearTimeout(settled);
			stop();
		};
	}
}

/** The output of one background job and how it ended. */
export class JobStream<End extends { status: 'ok' | 'failed' }> {
	readonly log = new LiveLines<LogRow>(LOG_LINES);
	end = $state<End | null>(null);
	readonly #sse = createSseClient();
	#count = 0;

	/** Follows a job from its first kept line; returns what stops it. */
	follow(id: string, onend?: (end: End) => void): () => void {
		return this.#sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => this.log.renew(),
			events: {
				line: (data) => {
					const text = said<string>(data);
					if (text !== undefined) this.log.add({ id: this.#count++, text });
				},
				end: (data, close) => {
					const end = said<End>(data);
					if (!end) return;
					this.log.flush();
					this.end = end;
					onend?.(end);
					close();
					// the page loads its data again, once (`live.jobsEnded`); the tray shows the end
					live.jobsEnded([id]);
					void jobsTray.refresh();
				}
			}
		});
	}
}
