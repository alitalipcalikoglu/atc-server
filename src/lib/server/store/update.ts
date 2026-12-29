// Changes an installed application: a newer template or another address, taken back when it does not start, and finished after a restart of the panel.
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { JOB_STOPPED } from '#lib/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { agent } from '#lib/server/agent/client.js';
import { listRepos } from '#lib/server/backup/backup-repos.js';
import { runBackup } from '#lib/server/backup/backups.js';
import { applyCaddy, caddyAfterUndo } from '#lib/server/caddy/load.js';
import { decryptSecret, encryptSecret } from '#lib/server/crypto.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { type ImagePins, stackPins } from '#lib/server/docker/image-pins.js';
import {
	getStack,
	keepPrevious,
	MAX_COMPOSE_BYTES,
	prepareStack,
	readCompose,
	STACK_ENV,
	stackImages,
	stackJob,
	type StackRow,
	updateStack
} from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { notify } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { errMessage } from '#lib/shared/error-message.js';
import { needHeavyPlace } from '#lib/server/platform/heavy-jobs.js';
import {
	cancelJob,
	follow,
	type Job,
	noStopFromHere,
	startJob
} from '#lib/server/platform/jobs.js';
import { resolveContainerSites } from '#lib/server/sites/container-sites.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { deleteSite } from '#lib/server/sites/sites.js';
import {
	envFile,
	panelValues,
	resolveAnswers,
	withPanelValues
} from '#lib/server/store/answers.js';
import {
	notPinned,
	pinImages,
	type PinnedLine,
	unpinned
} from '#lib/server/store/compose-import.js';
import { type Answer, pageAnswers, pageBack } from '#lib/server/store/page-answers.js';
import {
	editedByHand,
	fileHash,
	type InstallRow,
	listInstalls,
	looseSites,
	noOtherWayIn,
	readValues,
	savedPins,
	siteAddress,
	siteDomain,
	siteFor,
	siteHttps,
	STORE_JOB,
	StoreError,
	storeWorkRunning
} from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import { newerVersion, type StoreSource, type StoreTemplate } from '#lib/store.js';
import { eq } from 'drizzle-orm';

/** What an update does to the stack on the server; tests put their own in. */
export type UpdateSteps = {
	/** The backup of the stack and the panel's records before anything changes. */
	backup: () => Job;
	/** The compose file and `.env` as they are now. */
	current: () => Promise<{ compose: string; env: string }>;
	/** What the stack's containers run now, by digest. */
	pins: () => Promise<ImagePins>;
	/**
	 * Judges the new files and brings their images while the stack runs on with the old ones:
	 * nothing has changed when this is given up.
	 */
	prepare: (
		compose: string,
		env: string,
		emit: (line: string) => void,
		signal: AbortSignal
	) => Promise<void>;
	/** Leaves the files that are about to be replaced beside the new ones (`.previous`). */
	keep: (compose: string, env: string) => Promise<void>;
	/** Validates and writes the files. */
	write: (compose: string, env: string) => Promise<void>;
	/**
	 * `update` pulls and recreates; `up` brings the written file up. `within`: the signal of the
	 * update, which can be given up until the containers change.
	 */
	run: (verb: 'update' | 'up', within?: AbortSignal) => Job;
	/** The image of each service of the written file as compose resolves it; null: not known. */
	resolved: () => Promise<Record<string, string | null> | null>;
	/** Whether the web page of the app answers now; null: it has none. Left out: not looked at. */
	answers?: () => Promise<Answer | null>;
};

function defaultSteps(
	row: InstallRow,
	stackRow: StackRow,
	db: Db,
	web: StoreTemplate['web'] = undefined
): UpdateSteps {
	const read = (path: string) =>
		agent
			.call('fs.read', { path, maxBytes: MAX_COMPOSE_BYTES }, { timeoutMs: 20_000 })
			.then((r) => r.content);
	return {
		backup: () =>
			runBackup('manual', { repoIds: listRepos(db).map((r) => r.id), stack: row.stack }),
		current: async () => ({
			compose: await readCompose(stackRow),
			// only a file that is not there is an empty one: one that could not be read stops the
			// update before anything changes, or the way back would write an empty file over the
			// passwords
			env: await read(`${stackRow.dir}/${STACK_ENV}`).catch((err: unknown) => {
				if (err instanceof AgentError && err.code === 'not_found') return '';
				throw new Error(`${STACK_ENV} could not be read: ${errMessage(err)}`, { cause: err });
			})
		}),
		pins: () => stackPins(row.stack),
		prepare: (compose, env, emit, signal) => prepareStack(stackRow, compose, env, emit, signal),
		keep: (compose, env) => keepPrevious(stackRow, compose, env),
		write: (compose, env) => updateStack(stackRow, compose, env),
		run: (verb, within) => stackJob(stackRow, verb, false, agent, within),
		resolved: () => stackImages(stackRow),
		answers: () => pageAnswers(row.stack, web)
	};
}

const errorText = (e: unknown) => errMessage(e);

/**
 * What an update that has begun needs to be undone: written to the database before anything
 * changes. In memory only, it was lost with a panel that ended half way; the stack stayed with
 * some services new and some old, and the next try took that half-new state for "the previous
 * one".
 */
const updateJournal = z.object({
	version: z.string(),
	compose: z.string(),
	env: z.string(),
	pins: z.custom<ImagePins>((v) => typeof v === 'object' && v !== null),
	at: z.string(),
	/** The file was edited by hand: what comes back stays known as edited. None: before 1.68.11. */
	edited: z.boolean().optional()
});
export type UpdateJournal = z.infer<typeof updateJournal>;
const journalOf = (row: Pick<InstallRow, 'pendingUpdate'>): UpdateJournal | null =>
	row.pendingUpdate ? updateJournal.parse(JSON.parse(decryptSecret(row.pendingUpdate))) : null;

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
	opts: { overwrite?: boolean } = {}
): Job {
	const found = findTemplate(templateRef(row.source as StoreSource, row.templateId), db);
	if (!found) throw new StoreError('not_found', 'template not found');
	const t = found.template;
	const s = steps ?? defaultSteps(row, getStack(row.stack), db, t.web);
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
			const { values } = resolveAnswers(t, {}, readValues(row));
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
			const journal: UpdateJournal = journalOf(row) ?? {
				version: row.version,
				compose: bare,
				env: current.env,
				pins,
				at: new Date().toISOString(),
				edited
			};
			// newer images of the installed version: the files stay as they are, edits included
			const rewrite = newerVersion(t.version, row.version) || row.pendingUpdate !== null;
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
			const now = await s.pins().catch(() => ({}));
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
 * Tells an installed app the address it is reached at: the site is made, or tied to it when
 * somebody made it by hand, the address goes into the `.env`, and the app is started with it. An
 * app whose domain came after its installation never learnt it: its links and webhooks had none,
 * and it was removed without its site. With a site already, its own domain and
 * HTTPS are written.
 */
export async function setInstallAddress(
	row: InstallRow,
	given: { domain: string; https: boolean; gate?: boolean },
	db: Db = getDb(),
	steps?: UpdateSteps
): Promise<{ job: Job; domain: string; made: boolean }> {
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	if (!t) throw new StoreError('not_found', 'template not found');
	if (!t.web) throw new StoreError('domain', 'no web service');
	const kind = `${STORE_JOB}.update:${row.stack}` as const;
	needHeavyPlace(kind);
	if (storeWorkRunning(row.stack)) throw new StoreError('running', row.stack);
	let made: SiteRow | null = null;
	if (siteDomain(row, db) === null) {
		const loose = looseSites(row, t, db).find((s) => parseDomains(s).includes(given.domain));
		if (!loose && domainConflicts([given.domain], listSites(db), undefined, panelSite(), db).length)
			throw new StoreError('domain_taken', given.domain);
		// a site opened by hand counts as it is, not as the form asked
		if (t.web.https === 'required' && !(loose ? loose.tls !== 'none' : given.https))
			throw new StoreError('https_required', given.domain);
		if (!loose && given.gate) await noOtherWayIn(getStack(row.stack));
		try {
			made = loose
				? null
				: siteFor(t, row.stack, given.domain, given.https, given.gate === true, db);
			if (made) await applyCaddy();
		} catch (e) {
			if (made) {
				deleteSite(made.id, db);
				caddyAfterUndo(e);
			}
			throw new StoreError('domain', errMessage(e));
		}
		row = { ...row, siteId: made?.id ?? loose?.id ?? null };
		db.update(storeInstall)
			.set({ siteId: row.siteId })
			.where(eq(storeInstall.stack, row.stack))
			.run();
	}
	const values = panelValues(row.stack, siteDomain(row, db), siteHttps(row, db));
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	const job = startJob(
		kind,
		async (emit, signal) => {
			const { compose, env } = await s.current();
			noStopFromHere(signal);
			emit(`== ${values.ATC_URL}`);
			await s.write(compose, withPanelValues(env, values));
			try {
				await follow(s.run('up'), emit);
			} catch (e) {
				// the app runs on with the address it had
				emit(`!! ${errorText(e)}`);
				await s.write(compose, env);
				await follow(s.run('up'), emit);
				throw e;
			}
			db.update(storeInstall)
				.set({ siteUrl: values.ATC_URL, updatedAt: new Date().toISOString() })
				.where(eq(storeInstall.stack, row.stack))
				.run();
			await resolveContainerSites().then(() => applyCaddy());
			return { ok: true };
		},
		{ exclusive: true, cancellable: true }
	);
	return { job, domain: values.ATC_DOMAIN, made: made !== null };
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
		const told = (ok: boolean, body: string): void => {
			notify(
				'store.update',
				{
					key: `${row.stack}:reverted`,
					severity: ok ? 'warning' : 'critical',
					title: say(ok ? 'update_reverted' : 'update_not_reverted', {
						name: row.name,
						stack: row.stack,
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
						emit(`== the update begun at ${journal.at} did not end: back to ${journal.version}`);
						try {
							// right after a start of the server Docker may need longer than the panel
							let back: Awaited<ReturnType<typeof putBack>> | undefined;
							for (let left = again.tries; back === undefined;) {
								try {
									back = await putBack(stepsOf(row), journal, row, emit);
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
