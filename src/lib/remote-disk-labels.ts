import type { DiskKind } from '#lib/remote-disks.js';
import * as m from '#lib/paraglide/messages.js';

export const diskKindLabels: Record<DiskKind, () => string> = {
	smb: m.rdisk_kind_smb,
	nfs: m.rdisk_kind_nfs,
	sftp: m.rdisk_kind_sftp,
	s3: m.rdisk_kind_s3,
	webdav: m.rdisk_kind_webdav
};
