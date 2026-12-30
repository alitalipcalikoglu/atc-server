// Changes an installed application: a newer template or newer images, taken back when it does not start, and finished after a restart of the panel.
import { setTimeout as sleep } from 'node:timers/promises';
import { JOB_STOPPED } from '#lib/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { type ImagePins } from '#lib/server/docker/image-pins.js';
import { getStack } from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import {
	cancelJob,
	follow,
	type Job,
	noStopFromHere,
	startJob
} from '#lib/server/platform/jobs.js';
import { envFile, openAnswers, panelValues, resolveAnswers } from '#lib/server/store/answers.js';
import {
	notPinned,
	pinImages,
	type PinnedLine,
	unpinned
} from '#lib/server/store/compose-import.js';
import { pageBack } from '#lib/server/store/page-answers.js';
import {
	editedByHand,
	fileHash,
	type InstallRow,
	listInstalls,
	readValues,
	savedPins,
	siteAddress,
	siteDomain,
	siteHttps,
	STORE_JOB,
	StoreError
} from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { newerVersion, type StoreSource, type StoreTemplate } from '#lib/store.js';
import { eq } from 'drizzle-orm';
import { addressBack } from '#lib/server/store/address.js';
import {
	defaultSteps,
	errorText,
	journalOf,
	type UpdateJournal,
	type UpdateSteps
} from '#lib/server/store/update-steps.js';

/**
 * Reads what the containers run a few times: right after a start the engine is busy, and without the
 * digests the version that runs now cannot be brought back exactly.
 */
async function pinsNow(s: UpdateSteps, emit: (line: string) => void): Promise<ImagePins> {
	for (let left = pinsAgain.tries; ;) {
		try {
			// (none at all is an answer too: images built here have no digest)
			return await s.pins();
		} catch (e) {
			if (--left <= 0) {
				emit(
					`!! the digests of the new images could not be read (${errorText(e)}): read again tonight`
				);
				return {};
			}
		}
		await sleep(pinsAgain.pauseMs);
	}
}
export const pinsAgain = { tries: 4, pauseMs: 3000 };

/**
 * Puts the files of the journal back with their images pinned by digest and brings the stack up
 * (its services are watched like after any start). Returns what the record of the install says of
 * the file from here on: the lines from before the pins, and its hash. One that was edited by hand
 * keeps the earlier hash, or the next version would replace the edits without a word.
 */
async function putBack(
	s: UpdateSteps,
	j: Pick<UpdateJournal, 'compose' | 'env' | 'pins' | 'edited'>,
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
	await follow(s.run('up'), emit);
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

/**
 * Backs up first when asked (the stack and the panel's records, to every repository). A new
 * version of the template is then judged and its images are brought while the app runs on; only
 * then are the files written (the replaced ones stay beside them as `.previous`) and the stack is
 * started and watched. Newer images of the same version leave the files alone. A backup that did
 * not end complete stops the update before anything changes, and until the containers change the
 * update can be stopped. When it fails, the previous compose file and `.env` come back with the
 * previous images pinned by digest and the stack is brought up again; the job fails and says
 * whether the way back worked. `overwrite`: the admin was shown that the file was edited by hand.
 */
export function updateInstall(
	row: InstallRow,
	backupFirst: boolean,
	db: Db = getDb(),
	steps?: UpdateSteps,
	opts: { overwrite?: boolean; answers?: Record<string, string> } = {}
): Job {
	const found = findTemplate(templateRef(row.source as StoreSource, row.templateId), db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const s = steps ?? defaultSteps(row, getStack(row.stack), db, t.web);
	const begun = journalOf(row);
	/** An update that did not end; a change of the address that did not is no version to go back to. */
	const cut = begun?.address ? null : begun;
	// newer images of the installed version: the files stay as they are, edits included
	const rewrite = newerVersion(t.version, row.version) || cut !== null;
	const { values } = resolveAnswers(t, opts.answers ?? {}, readValues(row));
	// the old answers are asked of the new version before anything is touched
	const open = rewrite ? openAnswers(t, values) : [];
	if (open.length) throw new StoreError('answers', open.map((f) => f.key).join(', '));
	const set = (values: Partial<InstallRow>): void => {
		db.update(storeInstall).set(values).where(eq(storeInstall.stack, row.stack)).run();
	};
	return startJob(
		`${STORE_JOB}.update:${row.stack}`,
		async (emit, signal) => {
			const stopped = (): void => {
				if (signal.aborted) throw new Error(JOB_STOPPED);
			};
			if (backupFirst) {
				emit('== backup');
				// the stack and the panel's records: enough to come back to, without copying the server.
				// A partial backup fails its job too: an incomplete one is not one to come back to
				const backup = s.backup();
				const stop = (): void => void cancelJob(backup.id);
				signal.addEventListener('abort', stop, { once: true });
				await follow(backup, emit)
					.catch((e: unknown) => {
						throw new Error(`backup not complete, nothing was changed: ${errorText(e)}`, {
							cause: e
						});
					})
					.finally(() => signal.removeEventListener('abort', stop));
			}
			stopped();
			const env = envFile({
				...values,
				...panelValues(row.stack, siteDomain(row, db), siteHttps(row, db))
			});
			const current = await s.current();
			const pins = {
				...savedPins(row),
				...(await s.pins().catch((e: unknown) => {
					emit(`-- the running images could not be read: ${errorText(e)}`);
					return {};
				}))
			};
			const edited = editedByHand(row, current.compose);
			const bare = withoutPins(row, current.compose, t, pins);
			// The way back: the files as they are and the exact images running now. An update that
			// began earlier and never ended has written it down already, and what is on the disk and
			// running now is its half-done work, not "the previous version".
			const journal: UpdateJournal = cut ?? {
				version: row.version,
				compose: bare,
				env: current.env,
				pins,
				at: new Date().toISOString(),
				edited
			};
			if (rewrite && edited && !opts.overwrite) throw new Error(m.store_error_edited());
			emit(`== ${t.name} ${row.version} → ${t.version}`);
			if (rewrite) await s.prepare(t.compose, env, emit, signal);
			stopped();
			// a page that did not answer before says nothing about the new version
			const answered = (await s.answers?.().catch(() => null))?.ok === true;
			set({ pendingUpdate: encryptSecret(JSON.stringify(journal)) });
			// the way back has to outlive a power cut from here on
			await onDisk(db);
			try {
				if (rewrite) {
					// from here the files change
					noStopFromHere(signal);
					await s.keep(current.compose, current.env);
					await s.write(t.compose, env);
					await follow(s.run('up'), emit);
				} else {
					if (bare !== current.compose) {
						emit('-- the images a failed update had pinned follow their tags again');
						await s.write(bare, current.env);
					}
					await follow(s.run('update', signal), emit);
				}
				if (answered) await pageBack(s.answers, emit);
			} catch (e) {
				// given up while the images came: nothing was changed but the pins taken out
				if (signal.aborted) {
					if (!rewrite && bare !== current.compose) await s.write(current.compose, current.env);
					set({ pendingUpdate: null });
					throw e;
				}
				emit(`!! update failed: ${errorText(e)}`);
				emit(`== rollback to ${journal.version}`);
				let back: Awaited<ReturnType<typeof putBack>>;
				try {
					back = await putBack(s, journal, row, emit);
				} catch (err) {
					throw new Error(m.store_update_lost({ why: errorText(e), back: errorText(err) }), {
						cause: err
					});
				}
				set({ pendingUpdate: null, ...back });
				throw new Error(m.store_update_undone({ version: journal.version, why: errorText(e) }), {
					cause: e
				});
			}
			const now = await pinsNow(s, emit);
			set({
				version: t.version,
				color: t.color,
				valuesEnc: encryptSecret(JSON.stringify(values)),
				// the images were just pulled
				imageUpdate: false,
				images: Object.keys(now).length ? JSON.stringify(now) : null,
				...(rewrite
					? { fileHash: fileHash(t.compose), siteUrl: siteAddress(row, db) }
					: bare !== current.compose && !edited
						? { fileHash: fileHash(bare) }
						: {}),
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
 * At the start of the panel: an update the last run did not see the end of is put back to the
 * version from before it, and the admin is told. One that cannot be put back keeps its record: the
 * next start, or the next update, begins from it.
 */
export function recoverStoreUpdates(
	db: Db = getDb(),
	stepsOf: (row: InstallRow) => UpdateSteps = (row) => defaultSteps(row, getStack(row.stack), db),
	again = { tries: 4, pauseMs: 15_000 }
): Job[] {
	const jobs: Job[] = [];
	for (const row of listInstalls(db)) {
		const journal = journalOf(row);
		if (!journal) continue;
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
		try {
			jobs.push(
				startJob(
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
							told(true, '');
						} catch (e) {
							told(false, errorText(e));
							throw e;
						}
						return { ok: true };
					},
					{ exclusive: true }
				)
			);
		} catch (err) {
			log.warn({ err, stack: row.stack }, 'store update not put back');
		}
	}
	return jobs;
}
