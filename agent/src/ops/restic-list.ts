// Snapshot lists of any length without holding them: restic's `snapshots --json` is one JSON array
// on one line, read here element by element as it comes; the elements leave in pages that fit an
// agent frame (by count and by bytes).
import { MAX_FRAME_BYTES } from '../../../src/lib/shared/agent/protocol.ts';

/** One page of snapshots on the wire: well under a frame, with room for the envelope. */
export const PAGE_BYTES = Math.floor(MAX_FRAME_BYTES / 4);
export const PAGE_COUNT = 500;
/** A snapshot whose JSON alone is this long cannot be sent (it never is: paths and tags are few). */
export const SNAPSHOT_BYTES_MAX = Math.floor(MAX_FRAME_BYTES / 2);

/**
 * The elements of one top-level JSON array, given in chunks of any size: each whole element (an
 * object) goes to `each` as text. `null` (no array at all) gives none. An element longer than
 * `max` characters ends the read: it could not be sent anyway, and is not held.
 */
export class JsonArrayReader {
	private depth = 0;
	private inString = false;
	private escaped = false;
	private parts: string[] = [];
	private length = 0;
	private from = -1;
	private seen = 0;

	constructor(
		private readonly each: (element: string) => void,
		private readonly max = SNAPSHOT_BYTES_MAX
	) {}

	/** How many elements were given so far. */
	get count(): number {
		return this.seen;
	}

	write(chunk: string): void {
		this.from = this.depth >= 2 ? 0 : -1;
		for (let i = 0; i < chunk.length; i++) {
			const c = chunk.charAt(i);
			if (this.inString) {
				if (this.escaped) this.escaped = false;
				else if (c === '\\') this.escaped = true;
				else if (c === '"') this.inString = false;
				continue;
			}
			if (c === '"') {
				if (this.depth < 2) throw new Error('snapshot list: a bare string in the array');
				this.inString = true;
			} else if (c === '{' || c === '[') {
				if (this.depth === 1) {
					if (c !== '{') throw new Error('snapshot list: an element that is not an object');
					this.from = i;
				}
				this.depth++;
			} else if (c === '}' || c === ']') {
				if (this.depth === 0) throw new Error('snapshot list: not a JSON array');
				this.depth--;
				if (this.depth === 1) {
					this.parts.push(chunk.slice(this.from, i + 1));
					this.done();
				}
			} else if (this.depth === 0 ? !/[\snul]/.test(c) : this.depth === 1 && !/[\s,]/.test(c))
				throw new Error('snapshot list: not a JSON array of objects');
		}
		if (this.depth >= 2 && this.from >= 0) this.keep(chunk.slice(this.from));
	}

	/** Throws when the array was not closed: a cut output is never taken for the whole list. */
	end(): void {
		if (this.depth !== 0 || this.inString) throw new Error('snapshot list: the output was cut');
	}

	private keep(part: string): void {
		this.length += part.length;
		if (this.length > this.max)
			throw new Error(`snapshot list: a snapshot of more than ${this.max} bytes`);
		this.parts.push(part);
	}

	private done(): void {
		const text = this.parts.join('');
		this.parts = [];
		this.length = 0;
		this.from = -1;
		if (text.length > this.max)
			throw new Error(`snapshot list: a snapshot of more than ${this.max} bytes`);
		this.seen++;
		this.each(text);
	}
}

/** Gathers rows into pages of at most `count` rows and `bytes` of JSON; `send` gets each in order. */
export class Pager<T> {
	private rows: T[] = [];
	private size = 2;

	constructor(
		private readonly send: (page: T[]) => void,
		private readonly count = PAGE_COUNT,
		private readonly bytes = PAGE_BYTES
	) {}

	add(row: T): void {
		const size = Buffer.byteLength(JSON.stringify(row)) + 1;
		if (size > SNAPSHOT_BYTES_MAX) throw new Error('snapshot list: a snapshot too long to send');
		if (this.rows.length > 0 && (this.rows.length >= this.count || this.size + size > this.bytes))
			this.flush();
		this.rows.push(row);
		this.size += size;
	}

	flush(): void {
		if (this.rows.length === 0) return;
		this.send(this.rows);
		this.rows = [];
		this.size = 2;
	}
}
