// Form actions of the remote disks card: add or edit (a job), reconnect, remove.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { agent } from '#lib/server/agent/client.js';
import { errText } from '#lib/server/platform/error-text.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import {
	applyRemoteDisk,
	getRemoteDisk,
	reconnectRemoteDisk,
	removeRemoteDisk
} from '#lib/server/host/remote-disks.js';
import { reposOnDisk } from '#lib/server/backup/backup-repos.js';
import { DISK_KINDS, diskMount } from '#lib/remote-disks.js';
import { diskFromForm } from '#lib/server/host/remote-disk-form.js';
import { remoteDiskName } from '#lib/shared/agent/ops.js';
import * as m from '#lib/paraglide/messages.js';

const AREA = 'remotedisk';
const text = (max: number) => z.string().max(max).optional();
const formSchema = z
	.object({
		mode: z.enum(['create', 'edit']),
		kind: z.enum(DISK_KINDS),
		name: z.string().max(64),
		readOnly: z.enum(['true', 'false']),
		uid: text(10),
		gid: text(10),
		uploadLimit: text(10),
		host: text(253),
		port: text(10),
		share: text(400),
		domain: text(256),
		path: text(1000),
		version: text(4),
		user: text(256),
		auth: z.enum(['password', 'key']).optional(),
		password: text(512),
		privateKey: text(20_000),
		endpoint: text(500),
		region: text(64),
		bucket: text(200),
		prefix: text(500),
		accessKey: text(256),
		secretKey: text(512),
		url: text(1000),
		hostKeys: text(8000)
	})
	.strict();

const FIELD_ERRORS: Record<string, () => string> = {
	name: m.rdisk_error_name,
	host: m.rdisk_error_host,
	share: m.rdisk_error_share,
	path: m.rdisk_error_path,
	endpoint: m.rdisk_error_url,
	url: m.rdisk_error_url,
	bucket: m.rdisk_error_bucket
};

export async function diskSaveAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, formSchema);
	if (!parsed.data) return invalid('save', m.rdisk_error_invalid(), parsed.fieldErrors);
	const { mode, ...fields } = parsed.data;
	const stored = getRemoteDisk(fields.name);
	if (mode === 'create' && stored)
		return invalid('save', m.rdisk_error_invalid(), { name: m.rdisk_error_exists() });
	if (mode === 'edit' && !stored) return invalid('save', m.rdisk_error_gone());
	const form = Object.fromEntries(
		Object.entries(fields).flatMap(([k, v]) => (v === undefined ? [] : [[k, v]]))
	);
	const r = diskFromForm(form, stored);
	if ('wrong' in r)
		return invalid(
			'save',
			m.rdisk_error_invalid(),
			Object.fromEntries(r.wrong.map((f) => [f, (FIELD_ERRORS[f] ?? m.rdisk_error_field)()]))
		);
	const { disk } = r;
	// the first answer is what the server shows for itself, and only after it is confirmed does the
	// password leave this server
	if (disk.kind === 'sftp' && !disk.hostKeys) {
		try {
			const { host, port } = disk;
			const { keys } = await agent.call('remote.hostKeys', { host, port }, { timeoutMs: 60_000 });
			return { kind: 'save', ok: true, hostKeys: keys };
		} catch (e) {
			return invalid('save', m.rdisk_error_invalid(), { host: errText(e) });
		}
	}
	return startAudited(
		event,
		AREA,
		mode,
		disk.name,
		() => applyRemoteDisk(disk, mode === 'create'),
		m.rdisk_error_running()
	);
}

async function withName(
	event: RequestEvent,
	kind: string,
	work: (name: string) => Promise<void>
): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ name: remoteDiskName }).strict());
	const name = parsed.data?.name;
	if (!name || !getRemoteDisk(name)) return invalid(kind, m.rdisk_error_gone());
	return guarded(event, AREA, kind, name, () => work(name));
}
export const diskReconnectAction = (event: RequestEvent): Promise<Outcome> =>
	withName(event, 'reconnect', reconnectRemoteDisk);
export const diskRemoveAction = (event: RequestEvent): Promise<Outcome> =>
	withName(event, 'remove', async (name) => {
		const used = reposOnDisk(diskMount(name));
		if (used.length)
			throw new Error(m.rdisk_error_has_repo({ names: used.map((r) => r.name).join(', ') }));
		await removeRemoteDisk(name);
	});
