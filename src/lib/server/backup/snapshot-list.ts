// The whole snapshot list of a repository as the panel holds it. Most snapshots of a repository name
// the same folders, tags and host: each text is kept once, however many rows say it, and what the
// list takes is counted, so a huge repository ends in a message, not in a panel without memory.
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

/** What the list of a page may take; a repository of 100 000 snapshots of the same folders stays below. */
export const SNAPSHOT_LIST_MAX_BYTES = 64 * 1024 * 1024;
/**
 * What all of them may take together: those being read, those the pages keep and those a job works
 * with (review: only finished ones were counted). Half of the panel's heap (256 MB).
 */
export const SNAPSHOT_TOTAL_BYTES = 128 * 1024 * 1024;
/** A row without its shared texts: ids, time, figures (measured in snapshot-list.spec.ts). */
const ROW_BYTES = 600;
/** The same without the figures. */
const LEAN_ROW_BYTES = 350;
/** What V8 needs around a text or an entry of a list. */
const ENTRY_BYTES = 40;

/** `users`: whoever read it or keeps it, and every request that works with it now. */
type Token = { bytes: number; users: number };
const held = new Set<Token>();
const owners = new WeakMap<readonly ResticSnapshot[], Token>();
/** A list nobody gave back (its job died): it stops counting when it is really gone. */
const lost = new FinalizationRegistry<Token>((t) => held.delete(t));
/** What all lists take now (tests). */
export const snapshotBytes = (): number => [...held].reduce((sum, t) => sum + t.bytes, 0);

/** Drops one list that is only kept for speed; false when there is none. */
let relieve = (): boolean => false;
export const onSnapshotPressure = (drop: () => boolean): void => void (relieve = drop);

const letGo = (token: Token): void => {
	if (--token.users <= 0) held.delete(token);
};
/** Whoever read or kept the list needs it no more; its share is free once nobody uses it. */
export function releaseList(rows: readonly ResticSnapshot[] | null | undefined): void {
	const token = rows && owners.get(rows);
	if (token && token.users > 0) letGo(token);
}
/**
 * Works with a list somebody else keeps: it counts until the returned function is called (once).
 * Review: a list the cache dropped was called free while a page still worked with it.
 */
export function useList(rows: readonly ResticSnapshot[] | null | undefined): () => void {
	const token = rows && owners.get(rows);
	if (!token) return () => undefined;
	// dropped between the cache's answer and this line: it counts again
	token.users++;
	held.add(token);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		letGo(token);
	};
}

/** `size`: the list alone is over its limit; `shared`: other lists leave it no room right now. */
export class ListTooBig extends Error {
	constructor(readonly why: 'size' | 'shared') {
		super(`snapshot list: ${why}`);
	}
}

/** What the reader of such a repository hears: the message says what goes on working. */
export class ListTooLong extends Error {}

export class SnapshotList {
	readonly rows: ResticSnapshot[] = [];
	bytes = 0;
	private readonly token: Token = { bytes: 0, users: 1 };
	private readonly texts = new Map<string, string>();
	private readonly lists = new Map<string, string[]>();

	/** `lean`: without the figures, for a job that needs every snapshot of a huge repository. */
	constructor(private readonly lean = false) {
		held.add(this.token);
	}

	/** Books what was added since; throws when it is too much, and the list is of no use then. */
	book(): void {
		this.token.bytes = this.bytes;
		const max = this.lean ? SNAPSHOT_TOTAL_BYTES : SNAPSHOT_LIST_MAX_BYTES;
		let why: 'size' | 'shared' | null = this.bytes > max ? 'size' : null;
		while (!why && snapshotBytes() > SNAPSHOT_TOTAL_BYTES) if (!relieve()) why = 'shared';
		if (!why) return;
		this.drop();
		throw new ListTooBig(why);
	}

	/** Read to its end: whoever got the rows gives them back with `releaseList`. */
	done(): ResticSnapshot[] {
		owners.set(this.rows, this.token);
		lost.register(this.rows, this.token);
		return this.rows;
	}

	drop(): void {
		held.delete(this.token);
	}

	private text(value: string): string {
		const kept = this.texts.get(value);
		if (kept !== undefined) return kept;
		this.texts.set(value, value);
		// two bytes a character at most
		this.bytes += value.length * 2 + ENTRY_BYTES;
		return value;
	}

	private list(values: string[]): string[] {
		const key = JSON.stringify(values);
		const kept = this.lists.get(key);
		if (kept) return kept;
		const own = values.map((v) => this.text(v));
		this.lists.set(key, own);
		this.bytes += key.length * 2 + own.length * 8 + ENTRY_BYTES;
		return own;
	}

	add(s: ResticSnapshot): void {
		this.bytes += this.lean ? LEAN_ROW_BYTES : ROW_BYTES;
		this.rows.push({
			...s,
			...(this.lean ? { summary: null } : {}),
			hostname: this.text(s.hostname),
			paths: this.list(s.paths),
			tags: this.list(s.tags)
		});
	}
}

/** About what a finished list takes, for the cache that keeps a few of them. */
export function listBytes(rows: readonly ResticSnapshot[]): number {
	const seen = new Set<string[]>();
	let bytes = rows.length * ROW_BYTES;
	for (const { paths, tags } of rows)
		for (const list of [paths, tags]) {
			if (seen.has(list)) continue;
			seen.add(list);
			for (const v of list) bytes += v.length * 2 + ENTRY_BYTES;
		}
	return bytes;
}
