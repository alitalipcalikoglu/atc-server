import { z } from 'zod';

export type FieldErrors = Record<string, string>;

export type ParsedForm<T> =
	| { data: T; fieldErrors?: undefined; values?: undefined }
	| { data?: undefined; fieldErrors: FieldErrors; values: Record<string, string> };

/**
 * Validate a form POST against a strict zod object schema; unknown fields are rejected by the schema.
 * A form whose fields depend on one of its own values (the questions of a store template) names
 * its schema once those values are read: `schema` may be a function of them.
 */
export async function parseForm<S extends z.ZodType>(
	request: Request,
	schema: S | ((raw: Record<string, string>) => S)
): Promise<ParsedForm<z.output<S>>> {
	const form = await request.formData();
	const raw: Record<string, string> = {};
	for (const [key, value] of form.entries()) {
		if (typeof value === 'string') raw[key] = value;
	}
	const result = (typeof schema === 'function' ? schema(raw) : schema).safeParse(raw);
	if (result.success) return { data: result.data };
	const fieldErrors: FieldErrors = {};
	for (const issue of result.error.issues) {
		const key = issue.path.length > 0 ? String(issue.path[0]) : '_form';
		fieldErrors[key] ??= issue.message;
	}
	return { fieldErrors, values: raw };
}

/** A switch of a form, sent as text. */
export const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
