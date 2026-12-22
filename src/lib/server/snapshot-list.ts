// The whole snapshot list of a repository as the panel holds it. Most snapshots of a repository name
// the same folders, tags and host: each text is kept once, however many rows say it, and what the
// list takes is counted, so a huge repository ends in a message, not in a panel without memory.
import type { ResticSnapshot } from '#lib/shared/agent/ops.js';

/** What one list may take; a repository of 100 000 snapshots of the same folders stays below. */
export const SNAPSHOT_LIST_MAX_BYTES = 64 * 1024 * 1024;
/** A row without its shared texts: ids, time, figures (measured in snapshot-list.spec.ts). */
const ROW_BYTES = 600;
/** What V8 needs around a text or an entry of a list. */
const ENTRY_BYTES = 40;

export class SnapshotList {
	readonly rows: ResticSnapshot[] = [];
	bytes = 0;
	private readonly texts = new Map<string, string>();
	private readonly lists = new Map<string, string[]>();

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
		this.bytes += ROW_BYTES;
		this.rows.push({
			...s,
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
