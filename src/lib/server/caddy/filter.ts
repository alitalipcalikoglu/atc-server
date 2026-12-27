// Whether the Caddy that runs has the request limit and the web application firewall, and putting
// that build on the server (src/lib/shared/caddy-filter.ts). It is installed when somebody asks for
// it on a site, and from then on renewed at night like the packaged Caddy is by the system.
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

let active: string | null = null;
/** What the last look found; the config is made for it. */
export const filterReady = (): boolean => active !== null;

/** The names of the sites whose rules need it. */
export const sitesWithFilter = (db: Db = getDb()): string[] =>
	listSites(db)
		.filter((r) => needsFilter(readSiteRules(r)))
		.map((r) => r.name);

export async function lookAtFilter(a: AgentLike = agent): Promise<string | null> {
	active = (await a.call('caddy.filter.status', {}, { timeoutMs: 8_000 })).active;
	return active;
}

/**
 * The look before a config is made. Without an answer the load is given up when a site needs the
 * build: made for the packaged Caddy, the config would take the protection off without a word.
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
		if (wanted.length && !filterReady())
			fire(
				'caddy.filter',
				'build',
				{
					severity: 'critical',
					title: say('caddy_filter_missing'),
					body: say('caddy_filter_missing_body', { sites: wanted.join(', ') })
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
	if (has === CADDY_FILTER.version || (has === null && !sitesWithFilter(db).length)) return;
	if (runningJob(FILTER_JOB)) return;
	await untilDone(() => installFilter(apply, a));
}
