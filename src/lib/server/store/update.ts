// Changes an installed application: a newer template or newer images, taken back when it does not start, and finished after a restart of the panel.
import { STORE_JOB, stackWork } from '#lib/server/docker/stack-turn.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { JOB_STOPPED } from '#lib/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { type ImagePins, type PinDoubts } from '#lib/server/docker/image-pins.js';
import { getStack } from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import {
	cancelJob,
	follow,
	type Job,
	JobConflictError,
	startJob
} from '#lib/server/platform/jobs.js';
import { newChoices, openAnswers, resolveAnswers } from '#lib/server/store/answers.js';
import { notPinned } from '#lib/server/docker/compose-config.js';
import { pinImages, type PinnedLine, unpinned } from '#lib/server/docker/compose-pins.js';
import { type Answer, pageBack } from '#lib/server/store/page-answers.js';
import {
	editedByHand,
	fileHash,
	type InstallRow,
	listInstalls,
	readValues,
	savedPins,
	StoreError
} from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { newerVersion, type StoreSource, type StoreTemplate } from '#lib/store.js';
import { eq } from 'drizzle-orm';
import { addressBack } from '#lib/server/store/address.js';
import { journalOf, type UpdateJournal } from '#lib/server/store/update-journal.js';
import { newImages, newVersion, type Update } from '#lib/server/store/update-kinds.js';
import { defaultSteps, errorText, type UpdateSteps } from '#lib/server/store/update-steps.js';
import { readShape, shapeOf, type SiteAnswer, webNow } from '#lib/server/store/web-target.js';

/**
 * Reads what the containers run a few times: right after a start the engine is busy, and without the
 * digests the version that runs now cannot be brought back exactly.
 */
async function pinsNow(s: UpdateSteps, doubt?: (d: PinDoubts) => void): Promise<ImagePins> {
	for (let left = pinsAgain.tries; ;) {
		try {
			// (none at all is an answer too: images built here have no digest)
			return await s.pins(doubt);
		} catch (e) {
			if (--left <= 0) throw e;
		}
		await sleep(pinsAgain.pauseMs);
	}
}
export const pinsAgain = { tries: 4, pauseMs: 3000 };

/**
 * The images an update has to come back to. Unread, the ones of the record stood in for them, and an
 * app somebody changed outside the panel went back to a version that had not run: then nothing is
 * begun. A service without a container is known by the record alone, which is said.
 */
async function pinsBefore(
	s: UpdateSteps,
	row: InstallRow,
	emit: (line: string) => void
): Promise<{ pins: ImagePins; doubts: string[] }> {
	let doubts: string[] = [];
	const running = await pinsNow(s, ({ loose, mixed }) => {
		if (loose.length)
			emit(
				`!! neither digest nor id, a way back has only the tag of the image: ${loose.join(', ')}`
			);
		if (mixed.length)
			emit(`!! its containers run different images, a way back starts one: ${mixed.join(', ')}`);
		doubts = [...new Set([...loose, ...mixed])].sort();
	}).catch((e: unknown) => {
		throw new Error(m.store_update_pins_unread({ why: errorText(e) }), { cause: e });
	});
	const saved = savedPins(row);
	const alone = Object.keys(saved).filter((k) => !(k in running));
	if (alone.length)
		emit(`-- not running, known from the last start only: ${alone.sort().join(', ')}`);
	return { pins: { ...saved, ...running }, doubts };
}

/**
 * Puts the files of the journal back with their images pinned by digest and brings the stack up
 * (its services are watched like after any start). Returns what the record of the install says of
 * the file from here on: the lines from before the pins, and its hash. One that was edited by hand
 * keeps the earlier hash, or the next version would replace the edits without a word.
 */
async function putBack(
	s: UpdateSteps,
	j: Pick<UpdateJournal, 'compose' | 'env' | 'pins' | 'edited' | 'web'>,
	row: Pick<InstallRow, 'fileHash'>,
	emit: (line: string) => void
): Promise<Pick<InstallRow, 'fileHash' | 'pinned'>> {
	const services = Object.keys(j.pins);
	if (services.length)
		emit(`-- images pinned: ${services.map((k) => `${k} ${j.pins[k]}`).join(', ')}`);
	const pinned = pinImages(j.compose, j.pins);
	// before: a service left on its tag would start the version that just failed
	if (pinned.missed.length > 0) throw new Error(`images not pinned: ${pinned.missed.join(', ')}`);
	await s.write(pinned.yaml, j.env);
	// compose's own reading of it: what the line reader missed is found here
	const wrong = notPinned((await s.resolved()) ?? {}, j.pins);
	if (wrong.length > 0) throw new Error(`images not pinned: ${wrong.join(', ')}`);
	// the sites that moved already lead to the old place again as soon as it is there
	const back = j.web && { ...j.web, from: j.web.to, to: j.web.from };
	try {
		if (back) await s.announce?.(back, false);
		await follow(s.run('up'), emit);
		if (j.web) await s.move?.(j.web, true);
	} finally {
		if (back) await s.announce?.(back, true);
	}
	return {
		fileHash: (j.edited ?? editedByHand(row, j.compose)) ? row.fileHash : fileHash(pinned.yaml),
		pinned: pinned.lines.length ? JSON.stringify(pinned.lines) : null
	};
}

/**
 * The compose file without the pins a failed update left in it. An update on the pinned file
 * brought nothing, cleared the mark of the newer images and called that a success; the app stayed on
 * its old images until the template's version rose. `t`: for an install whose
 * update failed before the panel kept the lines, whose file is the template's own with these pins.
 */
function withoutPins(
	row: InstallRow,
	compose: string,
	t: Pick<StoreTemplate, 'compose' | 'version'>,
	pins: ImagePins
): string {
	if (row.pinned) return unpinned(compose, JSON.parse(row.pinned) as PinnedLine[]);
	return t.version === row.version && pinImages(t.compose, pins).yaml === compose
		? t.compose
		: compose;
}

/** What the app answered before its update. */
type Seen = { page: Answer | null; visits: SiteAnswer[] };

/**
 * Asked while nothing was touched: the backup may stop the app and start it again, and one that is
 * still starting would count as a page that never answered. One that did not answer before says
 * nothing about the new version.
 */
async function lookBefore(s: UpdateSteps, web: StoreTemplate['web']): Promise<Seen> {
	const page = (await s.answers?.(web).catch(() => null)) ?? null;
	const visits = ((await s.visit?.().catch(() => null)) ?? []).filter((v) => v.ok);
	return { page, visits };
}

/** Whether what answered before answers again: the page itself, and every address, not the first alone. */
async function provePage(
	s: UpdateSteps,
	seen: Seen,
	web: StoreTemplate['web'],
	emit: (line: string) => void
): Promise<void> {
	if (seen.page?.ok) await pageBack(seen.page, () => s.answers?.(web), emit);
	for (const v of seen.visits)
		await pageBack(
			v,
			async () => (await s.visit?.())?.find((x) => x.domain === v.domain) ?? null,
			emit,
			v.domain
		);
}

/**
 * The stack and the panel's records: enough to come back to, without copying the server. A partial
 * backup fails its job too: an incomplete one is not one to come back to.
 */
async function backedUp(
	s: UpdateSteps,
	emit: (line: string) => void,
	signal: AbortSignal
): Promise<void> {
	emit('== backup');
	const backup = s.backup();
	const stop = (): void => void cancelJob(backup.id);
	signal.addEventListener('abort', stop, { once: true });
	await follow(backup, emit)
		.catch((e: unknown) => {
			throw new Error(`backup not complete, nothing was changed: ${errorText(e)}`, { cause: e });
		})
		.finally(() => signal.removeEventListener('abort', stop));
}

/**
 * The way back: the files as they are and the exact images running now. An update that began earlier
 * and never ended (`cut`) has written it down already, and what is on the disk and running now is its
 * half-done work, not "the previous version".
 */
async function planWayBack(
	s: UpdateSteps,
	row: InstallRow,
	t: StoreTemplate,
	cut: UpdateJournal | null,
	emit: (line: string) => void
): Promise<Pick<Update, 'current' | 'bare' | 'edited' | 'journal'>> {
	const current = await s.current();
	const { pins, doubts } = cut
		? { pins: cut.pins, doubts: cut.doubts ?? [] }
		: await pinsBefore(s, row, emit);
	const edited = editedByHand(row, current.compose);
	const bare = withoutPins(row, current.compose, t, pins);
	const journal: UpdateJournal = cut ?? {
		version: row.version,
		compose: bare,
		env: current.env,
		pins,
		at: new Date().toISOString(),
		edited,
		doubts
	};
	return { current, bare, edited, journal };
}

const undoneText = (journal: UpdateJournal, e: unknown): string =>
	[
		m.store_update_undone({ version: journal.version, why: errorText(e) }),
		...(journal.doubts?.length
			? [m.store_update_doubts({ services: journal.doubts.join(', ') })]
			: [])
	].join(' ');

/**
 * Backs up first when asked (the stack and the panel's records, to every repository). A new
 * version of the template is then judged and its images are brought while the app runs on; only
 * then are the files written (the replaced ones stay beside them as `.previous`) and the stack is
 * started and watched. Newer images of the same version leave the files alone. A backup that did
 * not end complete stops the update before anything changes, and until the containers change the
 * update can be stopped. When it fails, the previous compose file and `.env` come back with the
 * previous images pinned by digest and the stack is brought up again; the job fails and says
 * whether the way back worked. `overwrite`: the admin was shown that the file was edited by hand.
 * A version whose page is at another service or port takes the sites of the app along; the old page
 * is looked at where it was, the new one where it is, and both the way a visitor comes.
 */
export function updateInstall(
	row: InstallRow,
	backupFirst: boolean,
	db: Db = getDb(),
	steps?: UpdateSteps,
	opts: { overwrite?: boolean; answers?: Record<string, string> } = {}
): Job {
	// a start, a stop or a deploy of it from another page: the update wrote its files and then could
	// neither start the stack nor go back
	const busy = stackWork(row.stack);
	if (busy) throw new JobConflictError(busy.kind, busy.id);
	const found = findTemplate(templateRef(row.source as StoreSource, row.templateId), db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	/** An update that did not end: its way back is still the one that counts. */
	const cut = journalOf(row);
	// a change of the address that did not end is no version to go back to: written over, the site
	// made for it and the settings of before were lost
	if (cut?.address) throw new StoreError('unfinished', row.stack);
	// newer images of the installed version: the files stay as they are, edits included
	const rewrite = newerVersion(t.version, row.version) || cut !== null;
	const previous = readValues(row);
	const { values, generated } = resolveAnswers(t, opts.answers ?? {}, previous);
	// The old answers are asked of the new version before anything is touched. A password made up here
	// would be shown to nobody.
	const open = rewrite
		? [
				...openAnswers(t, values, readShape(row)?.inAddress).map((f) => f.key),
				...newChoices(t, { ...previous, ...opts.answers }),
				...generated
			]
		: [];
	if (open.length) throw new StoreError('answers', open.join(', '));
	const set = (values: Partial<InstallRow>): void => {
		db.update(storeInstall).set(values).where(eq(storeInstall.stack, row.stack)).run();
	};
	return startJob(
		`${STORE_JOB}.update:${row.stack}`,
		async (emit, signal) => {
			const stopped = (): void => {
				if (signal.aborted) throw new Error(JOB_STOPPED);
			};
			const old = webNow(row, t, db);
			const seen = await lookBefore(s, old);
			if (backupFirst) await backedUp(s, emit, signal);
			stopped();
			const { current, bare, edited, journal } = await planWayBack(s, row, t, cut, emit);
			const u: Update = {
				...{ row, t, s, db, values, current, bare, edited, journal, cut, emit, signal, stopped },
				told: Object.keys(opts.answers ?? {}).filter((k) => opts.answers?.[k].trim()),
				overwrite: opts.overwrite === true
			};
			const kind = rewrite ? newVersion(u) : newImages(u, old);
			const web = await kind.prepare();
			set({ pendingUpdate: encryptSecret(JSON.stringify({ ...journal, web })) });
			// the way back has to outlive a power cut from here on
			await onDisk(db);
			try {
				if (web) await s.announce?.(web, false);
				await kind.change();
				if (web) {
					emit(`-- its page is at ${web.to.service}:${web.to.port} now: its sites follow`);
					await s.move?.(web, false);
					await s.announce?.(web, true);
				}
				await provePage(s, seen, kind.page, emit);
			} catch (e) {
				if (web) await s.announce?.(web, true);
				if (signal.aborted && kind.giveUp) {
					await kind.giveUp();
					set({ pendingUpdate: null });
					throw e;
				}
				emit(`!! update failed: ${errorText(e)}`);
				emit(`== rollback to ${journal.version}`);
				const back = await putBack(s, { ...journal, web }, row, emit).catch((err: unknown) => {
					throw new Error(m.store_update_lost({ why: errorText(e), back: errorText(err) }), {
						cause: err
					});
				});
				set({ pendingUpdate: null, ...back });
				throw new Error(undoneText(journal, e), { cause: e });
			}
			const now = await pinsNow(s).catch((e: unknown) => {
				emit(
					`!! the digests of the new images could not be read (${errorText(e)}): read again tonight`
				);
				return {};
			});
			set({
				version: t.version,
				color: t.color,
				// the images were just pulled
				imageUpdate: false,
				images: Object.keys(now).length ? JSON.stringify(now) : null,
				...kind.record(),
				pinned: null,
				pendingUpdate: null,
				updatedAt: new Date().toISOString()
			});
			return { ok: true };
		},
		{ exclusive: true, cancellable: true }
	);
}

/**
 * Puts a change of an app that did not end back to what was before it, and tells the admin. One that
 * cannot be put back keeps its record: the next start, or the next update, begins from it. Null:
 * nothing waits.
 */
export function recoverInstall(
	row: InstallRow,
	db: Db = getDb(),
	stepsOf: (row: InstallRow) => UpdateSteps = (row) => defaultSteps(row, getStack(row.stack), db),
	again = { tries: 4, pauseMs: 15_000 }
): Job | null {
	const journal = journalOf(row);
	if (!journal) return null;
	const app = { name: row.name, stack: row.stack };
	const told = (ok: boolean, body: string): void => {
		notify(
			'store.update',
			{
				key: `${row.stack}:reverted`,
				severity: ok ? 'warning' : 'critical',
				title: journal.address
					? say(ok ? 'address_reverted' : 'address_not_reverted', app)
					: say(ok ? 'update_reverted' : 'update_not_reverted', {
							...app,
							version: journal.version
						}),
				body,
				data: { stack: row.stack, version: journal.version }
			},
			{ db }
		);
	};
	/** Whether the app is back does not hang on whether the word of it could be written. */
	const tell = (ok: boolean, body: string): void => {
		try {
			told(ok, body);
		} catch (err) {
			log.error({ err, ok, ...app }, 'store: that an app was put back could not be told');
		}
	};
	return startJob(
		`${STORE_JOB}.update:${row.stack}`,
		async (emit) => {
			emit(
				`== the ${journal.address ? 'change of address' : 'update'} begun at ${journal.at} did not end: back to ${journal.address ? 'the address of before' : journal.version}`
			);
			try {
				// right after a start of the server Docker may need longer than the panel
				let back: Partial<InstallRow> | undefined;
				for (let left = again.tries; back === undefined;) {
					try {
						back = journal.address
							? await addressBack(stepsOf(row), journal, row.stack, emit, db).then(() => ({}))
							: await putBack(stepsOf(row), journal, row, emit);
					} catch (e) {
						if (--left <= 0) throw e;
						emit(`!! ${errorText(e)}; once more in ${again.pauseMs / 1000} s`);
						await sleep(again.pauseMs);
					}
				}
				db.update(storeInstall)
					.set({ pendingUpdate: null, ...back })
					.where(eq(storeInstall.stack, row.stack))
					.run();
			} catch (e) {
				tell(false, errorText(e));
				throw e;
			}
			tell(true, '');
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** At the start of the panel: whatever the last run did not see the end of. */
export function recoverStoreUpdates(
	db: Db = getDb(),
	stepsOf?: (row: InstallRow) => UpdateSteps,
	again?: { tries: number; pauseMs: number }
): Job[] {
	keepShapes(db);
	return listInstalls(db).flatMap((row) => {
		try {
			return recoverInstall(row, db, stepsOf, again) ?? [];
		} catch (err) {
			log.warn({ err, stack: row.stack }, 'store update not put back');
			return [];
		}
	});
}

/** Apps from before the panel kept it: what their version is known by, while its template is here. */
function keepShapes(db: Db): void {
	for (const row of listInstalls(db)) {
		if (row.shape !== null) continue;
		const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
		if (t?.version === row.version)
			db.update(storeInstall)
				.set({ shape: shapeOf(t) })
				.where(eq(storeInstall.stack, row.stack))
				.run();
	}
}
