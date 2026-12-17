// What a log-clearing form action says (journal, panel logs).
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';

export const clearedText = (data: Record<string, unknown>): string =>
	m.journal_cleared({ size: formatBytes(Number(data.freedBytes ?? 0)) });
