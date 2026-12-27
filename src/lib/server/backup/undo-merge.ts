// What a restore wrote into a record, kept as a short hash per column: taking the restore back
// puts the old value only into the columns that still hold what it wrote. A column someone changed
// since (another admin, the panel itself) keeps the newer value. Hashes, not values: the journal
// holds no copy of what was written (secrets included).
import { createHash } from 'node:crypto';

export type Hashes = Record<string, string>;

export const valueHash = (v: unknown): string =>
	createHash('sha256')
		.update(JSON.stringify(v ?? null))
		.digest('hex')
		.slice(0, 16);

/** A hash per column; the columns in `always` are left out, so they always go back. */
export const rowHashes = (row: object, always: readonly string[] = []): Hashes =>
	Object.fromEntries(
		Object.entries(row).flatMap(([k, v]) => (always.includes(k) ? [] : [[k, valueHash(v)]]))
	);

/**
 * The record to put back: `before` where the column still holds what the restore wrote (or where
 * nothing is known of that), the present value where it was changed since. `kept`: those columns.
 */
export function mergeBack(
	before: Record<string, unknown>,
	current: Record<string, unknown> | undefined,
	wrote: Hashes | null | undefined
): { row: Record<string, unknown>; kept: string[] } {
	if (!current || !wrote) return { row: before, kept: [] };
	const kept: string[] = [];
	const row: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(before)) {
		const changed = k in wrote && k in current && valueHash(current[k]) !== wrote[k];
		if (changed) kept.push(k);
		row[k] = changed ? current[k] : v;
	}
	return { row, kept };
}

/** The columns of `current` that no longer hold what the restore wrote. */
export function changedSince(current: Record<string, unknown>, wrote: Hashes): string[] {
	return Object.entries(wrote).flatMap(([k, h]) =>
		k in current && valueHash(current[k]) !== h ? [k] : []
	);
}
