// What an answer made of lines may take. An op that answers with the last lines of a log (an app,
// a container, the journal) took as many lines as it was asked for, however long they were: a log
// with a few very long lines made an answer longer than a frame, and the page of the log showed an
// error instead of the log (before that, the panel closed its connection over it: audit 2026-12-23).
// Now every line is cut to what a reader takes in one piece, and the newest lines that fit are sent.
import { LINE_PIECE } from './lines.ts';

/**
 * Room for the lines of one answer, as bytes on the way. A frame is 1 MiB (protocol.ts); the rest
 * is for what else the answer carries and for one line that goes over (see `newestThatFit`).
 */
export const ANSWER_BYTES = 512 * 1024;

/** A line as it is sent: one longer than a reader takes in one piece ends in "…". */
export const cutLine = (line: string): string =>
	line.length > LINE_PIECE ? `${line.slice(0, LINE_PIECE)}…` : line;

/** The bytes a value takes inside a frame, escapes included. */
export const wireBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/**
 * The newest of `items` (oldest first, as logs are) that fit in `room` bytes. The newest one is
 * always among them: after `cutLine` it is at most 6 × LINE_PIECE on the way, which a frame holds.
 */
export function newestThatFit<T>(items: readonly T[], room = ANSWER_BYTES): T[] {
	let used = 0;
	let from = items.length;
	while (from > 0) {
		// one more for the comma between two items
		const bytes = wireBytes(items[from - 1]) + 1;
		if (used + bytes > room && from < items.length) break;
		used += bytes;
		from--;
	}
	return from === 0 ? [...items] : items.slice(from);
}
