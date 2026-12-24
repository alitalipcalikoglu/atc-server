// The one way this process cuts a stream of text into lines. Every reader had its own loop, and
// most of them kept everything since the last line end and looked through all of it again with
// each piece that came: a program that never ends its line (a progress bar that only returns the
// carriage, a binary file sent to the terminal) made the root agent's memory and processor use grow
// for as long as somebody watched (audit 2026-12-23).
import { StringDecoder } from 'node:string_decoder';

/** The longest line handed on in one piece where people read it; a longer one comes in pieces. */
export const LINE_PIECE = 64 * 1024;
/**
 * The same where the panel reads the lines itself (a file as one line of base64): far above a log
 * line, and still a frame when each of its characters takes six on the way (protocol.ts).
 */
export const LINE_READ = 128 * 1024;
/** For lines that are taken apart here and never sent as they are (JSON a program writes). */
export const LINE_PARSED = 1024 * 1024;

export type LinesOptions = {
	/** Longest line in one piece (characters). */
	max?: number;
	/** What ends a line: `\n` unless told otherwise (`\0` for lists of names). */
	sep?: string;
	/**
	 * A carriage return alone ends a line too, as a terminal would draw it: progress bars write
	 * nothing else. Without it only a `\r` right before the line end is dropped.
	 */
	cr?: boolean;
};

/**
 * Hands each complete line to `each`. What waits for its end is never longer than `max`, and each
 * character that arrives is looked at once.
 */
export class Lines {
	private tail = '';
	/** The last piece ended in a `\r` that already ended a line: a `\n` right after it is its other half. */
	private afterCr = false;
	private decoder: StringDecoder | null = null;
	private readonly max: number;
	private readonly sep: string;
	private readonly cr: boolean;

	constructor(
		private readonly each: (line: string) => void,
		opts: LinesOptions = {}
	) {
		this.max = opts.max ?? LINE_PIECE;
		this.sep = opts.sep ?? '\n';
		this.cr = opts.cr === true && this.sep === '\n';
	}

	/** Bytes as they come off a pipe; a character cut in two by the pipe is put together again. */
	pushBytes(bytes: Buffer): void {
		this.decoder ??= new StringDecoder('utf8');
		this.push(this.decoder.write(bytes));
	}

	push(text: string): void {
		let start = 0;
		if (this.afterCr && text.length) {
			this.afterCr = false;
			if (text[0] === '\n') start = 1;
		}
		for (;;) {
			const end = this.nextEnd(text, start);
			if (end < 0) break;
			this.line(text.slice(start, end));
			start = end + 1;
			if (text[end] === '\r') {
				if (start < text.length) {
					if (text[start] === '\n') start++;
				} else this.afterCr = true;
			}
		}
		this.keep(start === 0 ? text : text.slice(start));
	}

	/** What is left without a line end, when the stream is over. */
	end(): void {
		if (this.decoder) this.keep(this.decoder.end());
		const rest = this.tail;
		this.tail = '';
		this.afterCr = false;
		if (rest) this.each(this.plain(rest));
	}

	/** Index of the next line end in `text` from `from`, or -1. */
	private nextEnd(text: string, from: number): number {
		const nl = text.indexOf(this.sep, from);
		if (!this.cr) return nl;
		const cr = text.indexOf('\r', from);
		if (cr < 0) return nl;
		return nl < 0 || cr < nl ? cr : nl;
	}

	private plain(line: string): string {
		return this.sep === '\n' && !this.cr && line.endsWith('\r') ? line.slice(0, -1) : line;
	}

	/** A complete line: what waited plus its last part. */
	private line(last: string): void {
		const whole = this.tail ? this.tail + last : last;
		this.tail = '';
		if (whole.length <= this.max) return void this.each(this.plain(whole));
		// its end came, but with more before it than is ever handed on in one piece
		this.pieces(whole, true);
	}

	/** Adds text without a line end; hands on full pieces of what waits, never the last part. */
	private keep(text: string): void {
		if (!text) return;
		this.tail = this.tail ? this.tail + text : text;
		if (this.tail.length > this.max) this.pieces(this.tail, false);
	}

	private pieces(text: string, all: boolean): void {
		let from = 0;
		while (text.length - from > this.max) {
			let to = from + this.max;
			// never between the two halves of one character
			const code = text.charCodeAt(to - 1);
			if (code >= 0xd800 && code <= 0xdbff) to--;
			this.each(text.slice(from, to));
			from = to;
		}
		const rest = text.slice(from);
		if (all) {
			if (rest) this.each(this.plain(rest));
			this.tail = '';
		} else this.tail = rest;
	}
}
