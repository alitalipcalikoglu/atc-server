import { signedIn } from '#lib/server/auth/signed-in.js';
import { errMessage } from '#lib/shared/error-message.js';
import { z } from 'zod';
import { invalid, startAudited, type Outcome } from '#lib/server/platform/action-kit.js';
import { goneTo } from '#lib/server/platform/gone.js';
import { requireSudo } from '#lib/server/auth/guard.js';
import { parseForm } from '#lib/server/platform/forms.js';
import { restoreAll, restoreItem } from '#lib/server/backup/restore-item.js';
import { loadArchive, openedBackup } from '#lib/server/backup/restore-view.js';
import { REFRESH } from '#lib/refresh.js';
import { inWhole, RESTORE_KINDS, RESTORE_TABS } from '#lib/restore.js';
import * as m from '#lib/paraglide/messages.js';
import type { Actions, PageServerLoad } from './$types';

const runOf = (id: string) => (/^\d{1,12}$/.test(id) ? openedBackup(Number(id)) : null);

export const load: PageServerLoad = async (event) => {
	event.depends(REFRESH.backups);
	requireSudo(event);
	const run = runOf(event.params.id);
	if (!run) goneTo('/backups?tab=snapshots');
	const tab = z
		.enum(RESTORE_TABS)
		.catch('all')
		.parse(event.url.searchParams.get('tab') ?? undefined);
	const view = await loadArchive(run).then(
		(v) => ({ ...v, failed: null }),
		(e: unknown) => ({
			runId: run.id,
			takenAt: null,
			openedAt: run.startedAt,
			path: run.log.split('\n')[0] ?? '',
			items: [],
			unread: null,
			unreadable: 0,
			failed: errMessage(e)
		})
	);
	return { tab, ...view };
};

/** Whether what is there now is saved before it is replaced; the window asks. */
const saveFirst = z
	.enum(['0', '1'])
	.default('0')
	.transform((v) => v === '1');
const fields = z
	.object({
		kind: z.enum(RESTORE_KINDS),
		/** The longest is the path of a folder. */
		id: z.string().min(1).max(4096),
		newerImages: z
			.enum(['0', '1'])
			.default('0')
			.transform((v) => v === '1'),
		saveFirst
	})
	.strict();

export const actions: Actions = {
	placeAll: async (event): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, z.object({ saveFirst }).strict());
		const run = runOf(event.params.id);
		if (!parsed.data || !run) return invalid('placeAll', m.restore_error_invalid());
		const first = parsed.data.saveFirst;
		const view = await loadArchive(run).catch((e: unknown) => errMessage(e));
		if (typeof view === 'string') return invalid('placeAll', view);
		const items = view.items.filter(inWhole);
		if (items.length === 0) return invalid('placeAll', m.restore_empty_title());
		return startAudited(
			event,
			'backups',
			'place-all',
			String(items.length),
			() => restoreAll(run, items, signedIn(event).username, { saveFirst: first }),
			m.restore_running()
		);
	},
	place: async (event): Promise<Outcome> => {
		requireSudo(event);
		const parsed = await parseForm(event.request, fields);
		const run = runOf(event.params.id);
		if (!parsed.data || !run) return invalid('place', m.restore_error_invalid());
		const { saveFirst: first, ...item } = parsed.data;
		return startAudited(
			event,
			'backups',
			'place',
			`${item.kind}:${item.id}`,
			() => restoreItem(run, item, signedIn(event).username, { saveFirst: first }),
			m.restore_running()
		);
	}
};
