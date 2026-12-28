import { z } from 'zod';

const list = z.array(z.string());

/** What a JSON column holds, by its schema; `damaged` is what one that does not read counts as. */
export function storedJson<T, D>(
	schema: z.ZodType<T>,
	text: string,
	damaged: (err: unknown) => D
): T | D {
	try {
		return schema.parse(JSON.parse(text));
	} catch (err) {
		return damaged(err);
	}
}

/**
 * A column that holds a list of names as JSON. `damaged` is what one that does not read counts as:
 * a single damaged row kept a whole page from opening.
 */
export const storedList = (text: string, damaged: (err: unknown) => string[]): string[] =>
	storedJson(list, text, damaged);
