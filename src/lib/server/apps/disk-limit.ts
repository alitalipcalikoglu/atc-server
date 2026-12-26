// The disk limit of an application: whether it can be set, and setting it.
import * as m from '#lib/paraglide/messages.js';
import { quotaStatus, type QuotaStatus, setDiskLimit } from '#lib/server/host/disk-quota.js';
import { errText } from '#lib/server/platform/error-text.js';

/** Why a disk limit cannot be set on this server, or null when it can (or nothing changes). */
export async function diskLimitProblem(
	next: number | null,
	current: number | null,
	status: () => Promise<QuotaStatus> = quotaStatus
): Promise<string | null> {
	if (next === current || next === null) return null;
	let s: QuotaStatus;
	try {
		s = await status();
	} catch (err) {
		// not "limits are off": the true reason, so that nobody goes to turn on what is on
		return m.apps_error_disk_limit_unread({ reason: errText(err) });
	}
	if (s.state === 'on') return null;
	if (s.state === 'unsupported')
		return s.reason === 'container'
			? m.apps_error_disk_limit_container()
			: s.reason === 'xfs'
				? m.apps_error_disk_limit_xfs()
				: m.apps_error_disk_limit_fstype({ fstype: s.fstype });
	return m.apps_error_disk_limit_off();
}

/**
 * Puts a changed limit on the app user. A limit removed needs nothing only when the server says
 * that quota is off or cannot be had; a state that could not be read fails the save, so that the
 * panel never shows "no limit" while the kernel goes on holding the old one (audit 2026-12-23).
 */
export async function applyDiskLimit(
	user: string,
	next: number | null,
	current: number | null,
	d: { status: () => Promise<QuotaStatus>; set: typeof setDiskLimit } = {
		status: quotaStatus,
		set: setDiskLimit
	}
): Promise<void> {
	if (next === current) return;
	if (next === null) {
		let state: QuotaStatus['state'];
		try {
			state = (await d.status()).state;
		} catch (err) {
			throw new Error(m.apps_error_disk_limit_unread({ reason: errText(err) }), { cause: err });
		}
		if (state !== 'on') return;
	}
	await d.set(user, next);
}
