// Form actions that clear log files: the whole journal (Services › Journal, service detail) and the
// log kinds of the maintenance tab. Container logs live in docker-actions.ts beside the other
// container actions.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { guarded, invalid, type Outcome } from '#lib/server/platform/action-kit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { clearLogs } from '#lib/server/panel/log-maintenance.js';
import { clearRestores } from '#lib/server/backup/restore-folders.js';
import { clearResticCache } from '#lib/server/backup/backup-connect.js';
import { DISK_KINDS } from '#lib/maintenance.js';
import * as m from '#lib/paraglide/messages.js';

export async function journalClearAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	return guarded(event, 'system', 'journal.clear', 'journal', () => clearLogs('journal'));
}

export async function clearLogsAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, z.object({ target: z.enum(DISK_KINDS) }).strict());
	if (!parsed.data) return invalid('logs', m.maintenance_error_invalid());
	const { target } = parsed.data;
	if (target === 'restores')
		return guarded(event, 'settings', 'restores.clear', 'restores', () => clearRestores());
	if (target === 'cache')
		return guarded(event, 'settings', 'cache.clear', 'restic', () => clearResticCache());
	return guarded(event, 'settings', 'logs.clear', target, () => clearLogs(target));
}
