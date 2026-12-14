// Maps agent journal entries to LogView rows (shared by the journal tab and the service detail page).
import { formatTime } from '#lib/format.js';
import * as m from '#lib/paraglide/messages.js';
import { priorityTone, type LogRow } from '#lib/services.js';
import type { JournalEntry } from '#lib/shared/agent/ops.js';

const priorityNames = [
	m.journal_priority_0,
	m.journal_priority_1,
	m.journal_priority_2,
	m.journal_priority_3,
	m.journal_priority_4,
	m.journal_priority_5,
	m.journal_priority_6,
	m.journal_priority_7
];

export function toLogRow(entry: JournalEntry, id: number): LogRow {
	const tone = priorityTone(entry.priority);
	return {
		id,
		time: formatTime(entry.at),
		source: entry.identifier ?? entry.unit ?? '',
		text: entry.message,
		tone,
		prefix: tone ? priorityNames[entry.priority]() : undefined
	};
}
