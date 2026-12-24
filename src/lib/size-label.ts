// A size as the pages say it. One that was measured in part (files the measuring could not read)
// is "at least" that much, and one that could not be measured at all is said as that: both used to
// be shown as plain figures, the second as "0 B" (audit 2026-12-23).
import { formatBytes } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';

export const sizeLabel = (bytes: number | null | undefined, partial = false): string =>
	bytes === null || bytes === undefined
		? m.size_unmeasured()
		: partial
			? m.size_at_least({ size: formatBytes(bytes) })
			: formatBytes(bytes);
