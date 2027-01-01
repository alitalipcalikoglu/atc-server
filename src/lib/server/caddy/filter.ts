// Whether the Caddy that runs has the request limit and the web application firewall, and putting
// that build on the server (src/lib/shared/caddy-filter.ts). It is installed when somebody asks for
// it on a site, and from then on renewed at night like the packaged Caddy is by the system.
import { youngerThan } from '#lib/shared/age.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { toLines } from '#lib/server/agent/lines.js';
import { needsFilter } from '#lib/server/caddy/shield.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { log } from '#lib/server/log.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { runningJob, startJob, untilDone, type Job } from '#lib/server/platform/jobs.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { readSiteRules } from '#lib/server/sites/site-rules.js';
import { CADDY_FILTER } from '#lib/shared/caddy-filter.js';

export const FILTER_JOB = 'caddy.filter';

/** Undefined: not looked at since the panel started. */
let active: string | null | undefined;
let broken: string | null = null;
/** What the last look found; the config is made for it. */
export const filterReady = (): boolean => typeof active === 'string';
/** Whether it is a build that has the encoder of caddy/findings.go; the first one did not. */
export const filterMasks = (): boolean => typeof active === 'string' && active !== '2.11.9-1';
/** The last look found that it does not run: sites that need it to keep something out are closed. */
export const filterMissing = (): boolean => active === null;

/** The names of the sites whose rules need it. */
export const sitesWithFilter = (db: Db = getDb()): string[] =>
	listSites(db)
		.filter((r) => needsFilter(readSiteRules(r)))
		.map((r) => r.name);

export async function lookAtFilter(a: AgentLike = agent): Promise<string | null> {
	const said = await a.call('caddy.filter.status', {}, { timeoutMs: 8_000 });
	({ active, broken } = said);
	return said.active;
}

/**
 * The look before a config is made. Without an answer the load is given up when a site needs the
 * build: made for the packaged Caddy, the config would close that site for no reason.
 */
export async function filterForLoad(db: Db = getDb(), a: AgentLike = agent): Promise<void> {
	const wanted = sitesWithFilter(db);
	try {
		await lookAtFilter(a);
	} catch (err) {
		if (wanted.length) throw err;
		log.debug({ err }, 'the build of Caddy was not looked at');
	}
	try {
		const sites = wanted.join(', ');
		if (wanted.length && !filterReady())
			fire(
				'caddy.filter',
				'build',
				{
					severity: 'critical',
					title: say('caddy_filter_missing'),
					body: say('caddy_filter_missing_body', { sites })
				},
				{ db }
			);
		else if (wanted.length && broken)
			fire(
				'caddy.filter',
				'build',
				{
					severity: 'critical',
					title: say('caddy_filter_broken'),
					body: say('caddy_filter_broken_body', { sites, error: broken })
				},
				{ db }
			);
		else resolve('caddy.filter', 'build', { title: say('caddy_filter_back') }, { db });
	} catch (err) {
		log.warn({ err }, 'the missing build of Caddy was not announced');
	}
}

/** Loads the config of all sites; given by its caller, as load.ts takes this module in. */
type Apply = () => Promise<unknown>;

export function installFilter(apply: Apply, a: AgentLike = agent): Job {
	return startJob(
		FILTER_JOB,
		async (emit) => {
			const r = await a.call(
				'caddy.filter.install',
				{},
				{ timeoutMs: 900_000, onEvent: toLines(emit) }
			);
			await apply();
			return r;
		},
		{ exclusive: true }
	);
}

export function removeFilter(apply: Apply, a: AgentLike = agent): Job {
	return startJob(
		FILTER_JOB,
		async (emit) => {
			// what Caddy runs must not name the handlers when the packaged one starts with it
			await apply();
			const r = await a.call(
				'caddy.filter.remove',
				{},
				{ timeoutMs: 300_000, onEvent: toLines(emit) }
			);
			await lookAtFilter(a);
			return r;
		},
		{ exclusive: true }
	);
}

/** A repair that did not help is not tried again with every save. */
const REPAIR_AGAIN_MS = 60 * 60_000;
let repairedAt = -Infinity;
/**
 * After a load that found the build missing or broken while a site needs it: put on the server
 * again at once, as those sites are closed until then. The job loads the config itself.
 */
export function repairFilter(
	apply: Apply,
	db: Db = getDb(),
	a: AgentLike = agent,
	now = Date.now()
): Job | null {
	if ((filterReady() && !broken) || !sitesWithFilter(db).length) return null;
	if (runningJob(FILTER_JOB) || youngerThan(repairedAt, REPAIR_AGAIN_MS, now)) return null;
	repairedAt = now;
	return installFilter(apply, a);
}

/**
 * Nightly: a panel release that pins a newer build has it installed here, and so has a server whose
 * sites need it and that does not have it (restored onto a new machine).
 */
export async function renewFilter(
	apply: Apply,
	db: Db = getDb(),
	a: AgentLike = agent
): Promise<void> {
	const has = await lookAtFilter(a);
	if (
		(has === CADDY_FILTER.version && !broken) ||
		(has === null && !broken && !sitesWithFilter(db).length)
	)
		return;
	if (runningJob(FILTER_JOB)) return;
	await untilDone(() => installFilter(apply, a));
}
