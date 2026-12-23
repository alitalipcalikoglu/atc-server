// What a log-clearing form action says (journal, panel logs).
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';

export const clearedText = (data: Record<string, unknown>): string => {
	const size = formatBytes(Number(data.freedBytes ?? 0));
	// the apps whose logs the agent may not touch: "cleared" alone would not be true for them
	const skipped = Array.isArray(data.skipped) ? data.skipped.map(String) : [];
	return skipped.length
		? m.logs_cleared_but({ size, apps: skipped.join(', ') })
		: m.journal_cleared({ size });
};
