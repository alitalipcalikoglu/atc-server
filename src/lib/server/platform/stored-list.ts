import { z } from 'zod';

const list = z.array(z.string());

/**
 * A column that holds a list of names as JSON. `damaged` is what one that does not read counts as:
 * a single damaged row kept a whole page from opening (audit 2026-12-23).
 */
export function storedList(text: string, damaged: (err: unknown) => string[]): string[] {
	try {
		return list.parse(JSON.parse(text));
	} catch (err) {
		return damaged(err);
	}
}
