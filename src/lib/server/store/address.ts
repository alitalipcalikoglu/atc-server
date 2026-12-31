// The address an installed application is reached at: its site, and what the app itself is told of it.
import { STORE_JOB, stackWork } from '#lib/server/docker/stack-turn.js';
import * as m from '#lib/paraglide/messages.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { encryptSecret } from '#lib/server/crypto.js';
import { onDisk } from '#lib/server/db/durable.js';
import { type Db, getDb } from '#lib/server/db/index.js';
import { storeInstall } from '#lib/server/db/schema.js';
import { getStack } from '#lib/server/docker/stacks.js';
import { needHeavyPlace } from '#lib/server/platform/heavy-jobs.js';
import { follow, type Job, startJob } from '#lib/server/platform/jobs.js';
import { resolveContainerSites } from '#lib/server/sites/container-sites.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { deleteSite, getSite } from '#lib/server/sites/sites.js';
import { panelValues, withPanelValues } from '#lib/server/store/answers.js';
import {
	getInstall,
	type InstallRow,
	looseSites,
	noOtherWayIn,
	siteDomain,
	siteFor,
	siteHttps,
	StoreError
} from '#lib/server/store/store.js';
import { findTemplate, templateRef } from '#lib/server/store/templates.js';
import { type StoreSource } from '#lib/store.js';
import { eq } from 'drizzle-orm';
import { setTimeout as sleep } from 'node:timers/promises';
import { journalOf, type UpdateJournal } from '#lib/server/store/update-journal.js';
import { defaultSteps, errorText, type UpdateSteps } from '#lib/server/store/update-steps.js';
import { webOf } from '#lib/server/store/web-target.js';

type Pointed = { pointed: string[]; failed: { domain: string; error: string }[] };
/**
 * Tells an installed app the address it is reached at: the site is made, or tied to it when
 * somebody made it by hand, the address goes into the `.env`, and the app is started with it. An
 * app whose domain came after its installation never learnt it: its links and webhooks had none,
 * and it was removed without its site. With a site already, its own domain and
 * HTTPS are written. When any of it fails, or the panel ends half way (`recoverStoreUpdates`), all of
 * it goes back: the files, the record and the site made for it.
 */
export async function setInstallAddress(
	row: InstallRow,
	given: {
		domain: string;
		https: boolean;
		gate?: boolean;
		/** Points the domain of a site made here at this server, once all of it has worked. */
		point?: (domain: string) => Promise<Pointed>;
	},
	db: Db = getDb(),
	steps?: UpdateSteps
): Promise<{ job: Job; domain: string; made: boolean }> {
	const t = findTemplate(templateRef(row.source as StoreSource, row.templateId), db)?.template;
	if (!t) throw new StoreError('not_found', 'template not found');
	// of the version that runs, which may not be the newest one
	const web = webOf(row, t, db);
	if (!web) throw new StoreError('domain', 'no web service');
	const kind = `${STORE_JOB}.update:${row.stack}` as const;
	needHeavyPlace(kind);
	if (stackWork(row.stack)) throw new StoreError('running', row.stack);
	const s = steps ?? defaultSteps(row, getStack(row.stack), db);
	const set = (values: Partial<InstallRow>): void => {
		db.update(storeInstall).set(values).where(eq(storeInstall.stack, row.stack)).run();
	};
	// read before anything is made: the way back, written down with the site it takes away again
	const now = await s.current();
	const cut = journalOf(row);
	// the way back of an update that did not end is not written over
	if (cut && !cut.address) throw new StoreError('unfinished', row.stack);
	const journalWith = (made: string | null): UpdateJournal => ({
		...(cut ?? { version: row.version, ...now, pins: {}, at: new Date().toISOString() }),
		// a change before this one that did not end: its way back is still the one that counts
		address: {
			siteId: cut?.address ? cut.address.siteId : row.siteId,
			made: made ?? cut?.address?.made ?? null
		}
	});
	let loose: SiteRow | undefined;
	if (siteDomain(row, db) === null) {
		loose = looseSites(row, { web }, db).find((s) => parseDomains(s).includes(given.domain));
		if (!loose && domainConflicts([given.domain], listSites(db), undefined, panelSite(), db).length)
			throw new StoreError('domain_taken', given.domain);
		// a site opened by hand counts as it is, not as the form asked
		if (web.https === 'required' && !(loose ? loose.tls !== 'none' : given.https))
			throw new StoreError('https_required', given.domain);
		if (!loose && given.gate) await noOtherWayIn(getStack(row.stack));
	}
	// One change: a panel that ended between them left a site that belonged to nothing. From here to
	// the job nothing is waited for, so no other work on the app comes between.
	const { journal, made } = db.transaction(() => {
		// another request was faster while the files were read
		if (
			stackWork(row.stack) ||
			(getInstall(row.stack, db)?.pendingUpdate ?? null) !== row.pendingUpdate
		)
			throw new StoreError('running', row.stack);
		const made =
			siteDomain(row, db) === null && !loose
				? siteFor({ ...t, web }, row.stack, given.domain, given.https, given.gate === true, db)
				: null;
		const journal = journalWith(made?.id ?? null);
		set({
			siteId: made?.id ?? loose?.id ?? row.siteId,
			pendingUpdate: encryptSecret(JSON.stringify(journal))
		});
		return { journal, made };
	});
	const tied = getInstall(row.stack, db) ?? row;
	const values = panelValues(row.stack, siteDomain(tied, db), siteHttps(tied, db));
	let job: Job;
	try {
		job = startJob(
			kind,
			async (emit) => {
				emit(`== ${values.ATC_URL}`);
				let changed = false;
				try {
					// the way back has to outlive a power cut from here on
					await onDisk(db);
					if (made) await applyCaddy();
					changed = true;
					await s.write(now.compose, withPanelValues(now.env, values));
					await follow(s.run('up'), emit);
					await resolveContainerSites().then(() => applyCaddy());
				} catch (e) {
					// all of it goes back: the app runs on with the address it had, and without the new site
					emit(`!! ${errorText(e)}`);
					try {
						if (changed) await addressBack(s, journal, row.stack, emit, db);
						else await dropAddress(row.stack, before(), row.pendingUpdate, db);
					} catch (err) {
						throw new Error(m.store_address_lost({ why: errorText(e), back: errorText(err) }), {
							cause: err
						});
					}
					throw e;
				}
				set({
					siteUrl: values.ATC_URL,
					pendingUpdate: null,
					updatedAt: new Date().toISOString()
				});
				await tellVisit(s, values.ATC_DOMAIN, emit);
				// only now: a record made for a change that was taken back stayed at the DNS service
				const dns = made && given.point ? await given.point(given.domain) : null;
				for (const f of dns?.failed ?? []) emit(`!! DNS ${f.domain}: ${f.error}`);
				return { ok: true, dns };
			},
			// not to be given up while it waits for its turn: the site is there by now
			{ exclusive: true }
		);
	} catch (e) {
		await dropAddress(row.stack, before(), row.pendingUpdate, db);
		throw e;
	}
	return { job, domain: values.ATC_DOMAIN, made: made !== null };

	/** What the record said when this began; `row` is never written to. */
	function before(): { siteId: string | null; made: string | null } {
		return { siteId: row.siteId, made: made?.id ?? null };
	}
}

/** A new site may wait for its certificate for a while: said, and no reason to take it back. */
async function tellVisit(
	s: UpdateSteps,
	domain: string,
	emit: (line: string) => void
): Promise<void> {
	for (let left = visitWait.tries; ;) {
		const now = (await s.visit?.().catch(() => null))?.find((v) => v.domain === domain);
		if (!now) return;
		if (now.ok) return emit(`-- the address answers (${now.status})`);
		if (--left <= 0)
			return emit(
				`!! the address does not answer visitors yet (${now.status === null ? 'no connection; its certificate may still be on its way' : `HTTP ${now.status}`})`
			);
		await sleep(visitWait.pauseMs);
	}
}
export const visitWait = { tries: 5, pauseMs: 2000 };

/** The record of before a change of the address; the site made for it goes. */
async function dropAddress(
	stack: string,
	{ siteId, made }: { siteId: string | null; made: string | null },
	pendingUpdate: string | null,
	db: Db
): Promise<void> {
	const gone = db.transaction(() => {
		db.update(storeInstall)
			.set({ siteId, pendingUpdate })
			.where(eq(storeInstall.stack, stack))
			.run();
		if (!made || !getSite(made, db)) return false;
		deleteSite(made, db);
		return true;
	});
	if (gone) await applyCaddy().catch((err: unknown) => caddyLater(err));
}

/** Starts the app with the files from before a change of its address, then puts the record back. */
export async function addressBack(
	s: UpdateSteps,
	j: UpdateJournal,
	stack: string,
	emit: (line: string) => void,
	db: Db
): Promise<void> {
	await s.write(j.compose, j.env);
	await follow(s.run('up'), emit);
	await dropAddress(stack, j.address ?? { siteId: null, made: null }, null, db);
	await resolveContainerSites();
}
