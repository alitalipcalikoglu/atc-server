import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { invalid, startAudited, type Outcome } from '#lib/server/action-kit.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/forms.js';
import { restoreItem } from '#lib/server/restore-item.js';
import { loadArchive, openedBackup } from '#lib/server/restore-view.js';
import { REFRESH } from '#lib/refresh.js';
import { RESTORE_KINDS } from '#lib/restore.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

const runOf = (id: string) => (/^\d{1,12}$/.test(id) ? openedBackup(Number(id)) : null);

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.backups);
	requireSudo(event);
	const run = runOf(event.params.id);
	if (!run) error(404);
	const tab = z
		.enum(RESTORE_KINDS)
		.catch('site')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const view = await loadArchive(run).then(
		(v) => ({ ...v, failed: null }),
		(e: unknown) => ({
			runId: run.id,
			takenAt: null,
			openedAt: run.startedAt,
			path: run.log.split('\n')[0] ?? '',
			items: [],
			failed: e instanceof Error ? e.message : String(e)
		})
	);
	return { tab, ...view };
};

const fields = z
	.object({
		kind: z.enum(RESTORE_KINDS),
		id: z.string().min(1).max(160),
		newerImages: z
			.enum(['0', '1'])
			.default('0')
			.transform((v) => v === '1')
	})
	.strict();

export const actions: Actions = {
	place: async (event): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, fields);
		const run = runOf(event.params.id);
		if (!parsed.data || !run) return invalid('place', m.restore_error_invalid());
		const item = parsed.data;
		return startAudited(
			event,
			'backups',
			'place',
			`${item.kind}:${item.id}`,
			() => restoreItem(run, item, event.locals.user!.username),
			m.restore_running()
		);
	}
};
