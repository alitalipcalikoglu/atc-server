// Remote disks (Server › Disks): the form of the five kinds and its way to the agent's specification
// and back. Pure, shared by the dialog and the server.
import { remoteDisk, type RemoteDisk, type RemoteDiskStatus } from '#lib/shared/agent/ops.js';

export const DISK_KINDS = ['smb', 'nfs', 'sftp', 's3', 'webdav'] as const;
export type DiskKind = (typeof DISK_KINDS)[number];
/** Never sent to the browser; a blank one in the form keeps the stored value. */
export const SECRET_FIELDS = ['password', 'privateKey', 'secretKey'] as const;
export type SecretField = (typeof SECRET_FIELDS)[number];
export type DiskForm = Record<string, string>;

export type RemoteDiskView = Omit<RemoteDiskStatus, 'state'> & {
	/** unknown: the agent did not answer. */
	state: RemoteDiskStatus['state'] | 'unknown';
	kind: DiskKind;
	mount: string;
	target: string;
	readOnly: boolean;
	/** What the edit form starts with, and which secrets are stored. */
	form: DiskForm;
	secrets: SecretField[];
};

export const diskMount = (name: string): string => `/mnt/${name}`;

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

export function diskToForm(d: RemoteDisk): { form: DiskForm; secrets: SecretField[] } {
	const form: DiskForm = {};
	const secrets: SecretField[] = [];
	for (const [key, value] of Object.entries(d)) {
		if (!isSecret(key)) form[key] = String(value);
		else if (value) secrets.push(key);
	}
	if (d.kind === 'sftp') form.auth = d.privateKey ? 'key' : 'password';
	return { form, secrets };
}

/** Where the files are, the way people write it. */
export function diskTarget(d: RemoteDisk): string {
	switch (d.kind) {
		case 'smb':
			return `//${d.host}${d.port === 445 ? '' : `:${d.port}`}/${d.share}`;
		case 'nfs':
			return `${d.host}:${d.path}`;
		case 'sftp':
			return `${d.user}@${d.host}${d.port === 22 ? '' : `:${d.port}`}:${d.path || '~'}`;
		case 's3':
			return `${d.endpoint.replace(/\/$/, '')}/${d.bucket}${d.prefix ? `/${d.prefix}` : ''}`;
		case 'webdav':
			return d.url;
	}
}
