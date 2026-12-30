// The answers an application is installed with: what was typed, what is made up, what the panel fills in.
import { randomBytes } from 'node:crypto';
import { answerProblems, type StoreField, type StoreTemplate } from '#lib/store.js';

/** A strong URL-safe secret, made in memory. */
export const generateSecret = (): string => randomBytes(24).toString('base64url');

/**
 * A value as compose reads it back literally (`$` included): in single quotes, and one that holds a
 * single quote or a line break in double quotes, with what means something there marked. A quote in
 * the default of an imported file ended the value, and what followed was read as lines of its own.
 */
const quoted = (v: string): string =>
	/['\r\n]/.test(v)
		? `"${v
				.replace(/[\\"$]/g, '\\$&')
				.replace(/\r/g, '\\r')
				.replace(/\n/g, '\\n')}"`
		: `'${v}'`;

/** `.env` lines. */
export function envFile(values: Record<string, string>): string {
	return (
		Object.entries(values)
			.map(([k, v]) => `${k}=${quoted(v)}`)
			.join('\n') + '\n'
	);
}

/** The panel's own keys for a stack with this site domain (or none). */
export const panelValues = (
	stackName: string,
	domain: string | null,
	https = true
): Record<string, string> => ({
	ATC_STACK: stackName,
	ATC_DOMAIN: domain ?? '',
	ATC_URL: domain ? `${https ? 'https' : 'http'}://${domain}` : '',
	ATC_HTTPS: String(Boolean(domain) && https)
});

/**
 * The template's answers: what was given, the defaults of what was not, and a fresh secret for each
 * empty generated password. `previous` (an update) keeps the answers of the installed version.
 */
export function resolveAnswers(
	t: Pick<StoreTemplate, 'fields'>,
	given: Record<string, string>,
	previous: Record<string, string> = {}
): { values: Record<string, string>; generated: string[] } {
	const values: Record<string, string> = {};
	const generated: string[] = [];
	for (const f of t.fields) {
		// a field left empty is not an answer: what was answered before stands
		const v = (given[f.key] ?? '').trim() || (previous[f.key] ?? '').trim();
		if (v !== '') values[f.key] = v;
		else if (f.type === 'password' && f.generate) {
			values[f.key] = generateSecret();
			generated.push(f.key);
		} else values[f.key] = f.default ?? '';
	}
	return { values, generated };
}

/**
 * The questions of a new version the answers given so far do not settle: one that has none and needs
 * one, one whose answer is no choice or no such value any more, and a password that would be made up
 * and shown to nobody. An answer that ran until now is not judged by its characters.
 */
export function openAnswers(
	t: Pick<StoreTemplate, 'fields' | 'compose'>,
	previous: Record<string, string>
): StoreField[] {
	const known = Object.fromEntries(
		t.fields.map((f) => [f.key, (previous[f.key] ?? '').trim() || (f.default ?? '')])
	);
	const problems = answerProblems(t, known);
	return t.fields.filter(
		(f) =>
			problems[f.key] === 'required' ||
			problems[f.key] === 'invalid' ||
			(f.type === 'password' && f.generate && !known[f.key])
	);
}

/** The `.env` with the panel's own keys written anew; every other line stays as it is. */
export function withPanelValues(env: string, values: Record<string, string>): string {
	const others = env
		.split('\n')
		.filter((l) => !Object.keys(values).some((k) => l.startsWith(`${k}=`)))
		.join('\n')
		.trimEnd();
	return `${others}${others ? '\n' : ''}${envFile(values)}`;
}
