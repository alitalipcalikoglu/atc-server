// Asks the registries whether the images of the installed applications have newer versions.
import { agent } from '#lib/server/agent/client.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { digestOf, runningDigests } from '#lib/server/docker/image-pins.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { serviceImages } from '#lib/server/store/compose-import.js';
import { checkTemplateSources } from '#lib/server/store/source-updates.js';
import { type InstallRow, listInstalls, recordPins, savedPins } from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import type { OpResult } from '#lib/shared/agent/ops.js';
import type { StoreSource } from '#lib/store.js';
import { eq } from 'drizzle-orm';

/** The images a compose file names literally (`image: name:tag`); computed ones are left out. */
export function composeImages(compose: string): string[] {
	const out = new Set<string>();
	for (const m of compose.matchAll(/^\s*image:\s*['"]?([^\s'"#]+)['"]?\s*(?:#.*)?$/gm))
		if (!m[1].includes('$')) out.add(m[1]);
	return [...out];
}

/** Images asked about in one agent call; the agent asks the registries one image at a time. */
const IMAGES_PER_CALL = 25;

/**
 * The daily look at the store: reads the sources own templates were imported from (a changed compose
 * file waits for the admin), then asks the registries, with HEAD requests only, whether the tags of
 * the installs have newer images than the ones pulled. An image several installs share is asked
 * about once; a failing registry only leaves the installs that use it as they were.
 */
export async function checkStoreUpdates(
	db: Db = getDb(),
	now = new Date(),
	sources: (db: Db) => Promise<unknown> = checkTemplateSources,
	ask: (images: string[]) => Promise<OpResult<'docker.image.updates'>> = (images) =>
		agent.call('docker.image.updates', { images }, { timeoutMs: 120_000 }),
	running: typeof runningDigests = runningDigests,
	record: typeof recordPins = recordPins
): Promise<{ checked: number; updates: number }> {
	await sources(db).catch(() => undefined);
	// what an install or an update could not write down at the time
	for (const row of listInstalls(db)) if (!row.images) await record(row.stack, db);
	const installs = listInstalls(db).map((row) => {
		const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
		return {
			row,
			compose: t?.compose ?? '',
			images: t ? composeImages(t.compose).slice(0, 50) : []
		};
	});
	const unique = [...new Set(installs.flatMap((i) => i.images))];
	type ImageAnswer = OpResult<'docker.image.updates'>['images'][number];
	const answers = new Map<string, ImageAnswer>();
	for (let i = 0; i < unique.length; i += IMAGES_PER_CALL) {
		const r = await ask(unique.slice(i, i + IMAGES_PER_CALL)).catch(() => null);
		for (const a of r?.images ?? []) answers.set(a.image, a);
	}
	// What each app runs, not what the tag names here: of two apps on one tag the first one's update
	// brought the image, and the other was said to be current while it ran the old one, security
	// fixes left out. The tag's copy is asked where nothing better is known.
	const runs = await running(installs.map((i) => i.row.stack)).catch((err: unknown) => {
		log.warn({ err }, 'store: what the apps run could not be read');
		return new Map<string, Record<string, string[]>>();
	});
	const newer = (row: InstallRow, compose: string, a: ImageAnswer): boolean => {
		if (a.remote === null) return a.update;
		const saved = savedPins(row);
		const own = Object.entries(serviceImages(compose))
			.filter(([, image]) => image === a.image)
			.flatMap(([service]) => {
				const recorded = digestOf(saved[service] ?? '');
				const digests = runs.get(row.stack)?.[service] ?? (recorded ? [recorded] : null);
				return digests ? [digests] : [];
			});
		return own.length ? own.some((digests) => !digests.includes(a.remote!)) : a.update;
	};
	let checked = 0;
	let updates = 0;
	for (const { row, compose, images } of installs) {
		// a registry that did not answer says nothing about its image
		const known = images.flatMap((i) => {
			const a = answers.get(i);
			return a && a.error === null ? [{ image: i, update: newer(row, compose, a) }] : [];
		});
		if (known.length === 0) continue;
		const update = known.some((i) => i.update);
		checked++;
		if (update) updates++;
		// told once, when the install first has newer images
		if (update && !row.imageUpdate)
			notify(
				'store.update',
				{
					key: row.stack,
					severity: 'info',
					title: say('images_update', { name: row.name, stack: row.stack }),
					body: known
						.filter((i) => i.update)
						.map((i) => i.image)
						.join(', '),
					data: { stack: row.stack, images: known.filter((i) => i.update).map((i) => i.image) }
				},
				{ db }
			);
		db.update(storeInstall)
			.set({ imageUpdate: update, imagesCheckedAt: now.toISOString() })
			.where(eq(storeInstall.stack, row.stack))
			.run();
	}
	return { checked, updates };
}
