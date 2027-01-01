// The answers an application is installed with: what was typed, what is made up, what the panel fills in.
import { randomBytes } from 'node:crypto';
import { addressKeys, answerProblems, type StoreField, type StoreTemplate } from '#lib/store.js';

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

/**
 * The answers that belong into the `.env` of this file. To Compose an empty value is a value:
 * `${KEY-default}` gives nothing then, and `${KEY+text}` the text. Where the file makes that
 * difference, a question left open leaves its line out.
 */
export function setInFile(compose: string, values: Record<string, string>): Record<string, string> {
	const told = new Set([...compose.matchAll(/\$\{([A-Za-z_]\w*)[-+]/g)].map(([, key]) => key));
	return Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== '' || !told.has(k)));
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
 * The choices a new version brings that nobody has made yet. Its default is a proposal for a new
 * install: taken silently it opened the sign-up that an administrator had closed in the file.
 */
export const newChoices = (
	t: Pick<StoreTemplate, 'fields'>,
	previous: Record<string, string>
): string[] =>
	t.fields.filter((f) => f.type === 'select' && !(f.key in previous)).map((f) => f.key);

/**
 * The questions of a new version the answers given so far do not settle: one that has none and needs
 * one, a choice it newly brings, one whose answer is no choice or no such value any more, and a password that would be made up
 * and shown to nobody. An answer that ran until now is not judged by its characters, unless the new
 * version puts it into an address where it did not stand before (`inAddress`; undefined: not known).
 * All of them are to be answered: what is left empty cannot be shown to anybody later.
 */
export function openAnswers(
	t: Pick<StoreTemplate, 'fields' | 'compose'>,
	previous: Record<string, string>,
	inAddress?: readonly string[]
): StoreField[] {
	const known = Object.fromEntries(
		t.fields.map((f) => [f.key, (previous[f.key] ?? '').trim() || (f.default ?? '')])
	);
	const problems = answerProblems(t, known);
	const newly = new Set(
		inAddress ? [...addressKeys(t.compose)].filter((k) => !inAddress.includes(k)) : []
	);
	const choices = newChoices(t, previous);
	return t.fields
		.filter(
			(f) =>
				choices.includes(f.key) ||
				problems[f.key] === 'required' ||
				problems[f.key] === 'invalid' ||
				(problems[f.key] === 'address' && newly.has(f.key)) ||
				(f.type === 'password' && f.generate && !known[f.key])
		)
		.map((f) => ({ ...f, required: true, generate: false }));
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

/**
 * The `.env` of the new version: the present one, with the panel's own keys, what was answered now
 * (`told`) and the keys it does not have yet. Written from the recorded answers alone, a sign-up
 * that was closed in the file, or a password changed there, went back to the day of the install.
 */
export function envOfVersion(
	env: string,
	t: Pick<StoreTemplate, 'compose'>,
	answers: { values: Record<string, string>; recorded: Record<string, string>; told: string[] },
	own: Record<string, string>
): string {
	const { values, recorded, told } = answers;
	// a question left open is no answer: the new version may bring one, or its own default
	const open = Object.keys(values).filter((k) => !(recorded[k] ?? '').trim());
	const kept = env
		.split('\n')
		.filter((l) => !open.some((k) => l === `${k}=''`))
		.join('\n');
	const has = (key: string) => new RegExp(`^\\s*(export\\s+)?${key}\\s*=`, 'm').test(kept);
	const written = Object.entries(setInFile(t.compose, values)).filter(
		([k]) => told.includes(k) || !has(k)
	);
	return withPanelValues(kept, { ...Object.fromEntries(written), ...own });
}
