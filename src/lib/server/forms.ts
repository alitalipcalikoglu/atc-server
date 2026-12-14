import type { z } from 'zod';

export type FieldErrors = Record<string, string>;

export type ParsedForm<T> =
	| { data: T; fieldErrors?: undefined; values?: undefined }
	| { data?: undefined; fieldErrors: FieldErrors; values: Record<string, string> };

/** Validate a form POST against a strict zod object schema; unknown fields are rejected by the schema. */
export async function parseForm<S extends z.ZodType>(
	request: Request,
	schema: S
): Promise<ParsedForm<z.output<S>>> {
	const form = await request.formData();
	const raw: Record<string, string> = {};
	for (const [key, value] of form.entries()) {
		if (typeof value === 'string') raw[key] = value;
	}
	const result = schema.safeParse(raw);
	if (result.success) return { data: result.data };
	const fieldErrors: FieldErrors = {};
	for (const issue of result.error.issues) {
		const key = issue.path.length > 0 ? String(issue.path[0]) : '_form';
		fieldErrors[key] ??= issue.message;
	}
	return { fieldErrors, values: raw };
}
