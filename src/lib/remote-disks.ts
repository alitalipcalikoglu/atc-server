// Remote disks (Server › Disks): the form of the five kinds and its way to the agent's specification
// and back. Pure, shared by the dialog and the server.
import type { RemoteDisk, RemoteDiskStatus } from '#lib/shared/agent/ops.js';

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

const isSecret = (key: string): key is SecretField =>
	(SECRET_FIELDS as readonly string[]).includes(key);

export function diskToForm(d: RemoteDisk): { form: DiskForm; secrets: SecretField[] } {
	const form: DiskForm = {};
	const secrets: SecretField[] = [];
	for (const [key, value] of Object.entries(d)) {
		// confirmed for one address: a changed one is asked again
		if (key === 'hostKeys') continue;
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
