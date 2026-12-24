// The remote disk form as the agent's specification. On the server: it checks against the agent's
// schema, and a page that imported it had the whole op table sent to the browser (audit 2026-12-23).
import { SECRET_FIELDS, type DiskForm, type SecretField } from '#lib/remote-disks.js';
import { remoteDisk, type RemoteDisk } from '#lib/shared/agent/ops.js';

const NUMBERS = ['port', 'uid', 'gid', 'uploadLimit'];
const isSecret = (key: string): key is SecretField =>
	(SECRET_FIELDS as readonly string[]).includes(key);

/** The form as a specification, or the names of the fields that are wrong. */
export function diskFromForm(
	form: DiskForm,
	stored: RemoteDisk | null
): { disk: RemoteDisk } | { wrong: string[] } {
	const { auth, ...fields } = form;
	const raw: Record<string, unknown> = {};
	for (const [key, text] of Object.entries(fields)) {
		const value = isSecret(key) ? text : text.trim();
		// an empty field means its default
		if (value === '') continue;
		raw[key] = NUMBERS.includes(key)
			? Number(value)
			: key === 'readOnly'
				? value === 'true'
				: value;
	}
	if (stored && stored.kind === raw.kind)
		for (const key of SECRET_FIELDS)
			if (raw[key] === undefined && key in stored) raw[key] = (stored as unknown as DiskForm)[key];
	// SFTP signs in with one of the two
	if (raw.kind === 'sftp') {
		delete raw[auth === 'key' ? 'password' : 'privateKey'];
		const needed = auth === 'key' ? 'privateKey' : 'password';
		if (!raw[needed]) return { wrong: [needed] };
	}
	if (raw.kind === 'smb') raw.user ??= 'guest';
	if (raw.kind === 'smb') raw.password ??= '';
	const parsed = remoteDisk.safeParse(raw);
	return parsed.success
		? { disk: parsed.data }
		: { wrong: [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? 'kind')))] };
}
