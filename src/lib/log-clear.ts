// Toast for the result of a log-clearing form action (journal, container, app logs).
import { toast } from 'svelte-sonner';
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';
import type { ActionOutcome } from '#lib/services.js';

export function reportLogClear(r: ActionOutcome): void {
	if (r.type === 'success' && r.data?.ok)
		toast.success(m.journal_cleared({ size: formatBytes(Number(r.data.freedBytes ?? 0)) }));
	else if (r.type === 'success' && typeof r.data?.error === 'string') toast.error(r.data.error);
}
