// Form-action bodies of going back to any moment: turned on and off, and used.
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { REWIND_DAYS } from '#lib/databases.js';
import { wallInstant } from '#lib/datetime.js';
import { dateTimePrefs } from '#lib/datetime-prefs.svelte.js';
import * as m from '#lib/paraglide/messages.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { AREA, idSchema, movedAway, ownDatabase } from '#lib/server/databases/database-actions.js';
import { engineOf } from '#lib/server/databases/engines/index.js';
import { setRewind } from '#lib/server/databases/rewind.js';
import { momentProblem, rewindInPlace, rewindToNew } from '#lib/server/databases/rewind-restore.js';
import { databaseInput } from '#lib/server/databases/rows.js';
import { guarded, invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { parseForm } from '#lib/server/platform/forms.js';

const daysField = z.coerce.number().int().min(REWIND_DAYS.min).max(REWIND_DAYS.max);

/** Keeps every change for so many days, or (`days` is "off") no longer. */
export async function rewindSetAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(
		event.request,
		z.object({ id: idSchema, days: z.union([z.literal('off'), daysField]) }).strict()
	);
	if (!parsed.data)
		return invalid('rewindSet', m.db_error_invalid(), {
			days: m.rewind_error_days({ min: REWIND_DAYS.min, max: REWIND_DAYS.max })
		});
	const row = ownDatabase(parsed.data.id);
	const days = parsed.data.days === 'off' ? null : parsed.data.days;
	if (!engineOf(row).rewind) return invalid('rewindSet', m.rewind_error_engine());
	if (days === null && row.guard) return invalid('rewindSet', m.db_guard_no_log());
	return startAudited(
		event,
		AREA,
		'rewind.set',
		row.id,
		() => setRewind(row, days),
		m.db_error_update_running(),
		{ days }
	);
}

const rewindForm = z
	.object({
		id: idSchema,
		/** As the clock of the panel shows it. */
		at: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/),
		target: z.enum(['new', 'place']),
		name: databaseInput.shape.name.optional()
	})
	.strict()
	.refine((f) => f.target === 'place' || f.name !== undefined, { path: ['name'] });

/** Puts a database back to a moment, into a new one or in its own place. */
export async function rewindAction(event: RequestEvent): Promise<Outcome> {
	requireSudo(event);
	const parsed = await parseForm(event.request, rewindForm);
	if (!parsed.data)
		return invalid('rewind', m.db_error_invalid(), {
			...(parsed.fieldErrors.at ? { at: m.rewind_error_at() } : {}),
			...(parsed.fieldErrors.name ? { name: m.db_error_name() } : {})
		});
	const row = ownDatabase(parsed.data.id);
	const { target, name = '' } = parsed.data;
	const away = target === 'place' ? await movedAway('rewind', row) : null;
	if (away) return away;
	const text = parsed.data.at;
	const at = wallInstant(text.length === 16 ? `${text}:00` : text, dateTimePrefs().zone);
	const problem = Number.isNaN(at.getTime()) ? m.rewind_error_at() : momentProblem(row, at);
	if (problem) return invalid('rewind', m.db_error_invalid(), { at: problem });
	const detail = { at: at.toISOString(), target };
	if (target === 'place')
		return startAudited(
			event,
			AREA,
			'rewind',
			row.id,
			() => rewindInPlace(row, at),
			m.db_error_busy(),
			detail
		);
	return guarded(
		event,
		AREA,
		'rewind',
		row.id,
		() => {
			const { row: made, job } = rewindToNew(row, at, name);
			return { jobId: job.id, id: made.id };
		},
		{ ...detail, name }
	);
}
