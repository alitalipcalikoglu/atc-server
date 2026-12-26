import { endInterruptedPersists } from '#lib/server/apps/release-writes.js';
import { sweepSiteLeftovers } from '#lib/server/sites/site-leftovers.js';
import { sweepDeployUploads } from '#lib/server/apps/deploy-jobs.js';
import { building } from '$app/env';
import { sequence, type Handle, type HandleServerError } from '@sveltejs/kit/hooks';
import { asOrigin, asPageRead } from '#lib/server/platform/page-read.js';
import { log } from '#lib/server/log.js';
import {
	cookieMaxAge,
	cookieName,
	getTextDirection,
	localizeHref
} from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import {
	knewOldName,
	openedElsewhere,
	sessionsOpen,
	sessionsFollowScheme,
	validateSession
} from '#lib/server/auth/sessions.js';
import {
	clearSessionCookie,
	readSessionCookie,
	setReadableCookie,
	setSessionCookie
} from '#lib/server/auth/cookies.js';
import { pruneLoginAttempts } from '#lib/server/auth/login.js';
import { ensureSetupToken } from '#lib/server/auth/setup.js';
import { isSetupDone } from '#lib/server/auth/users.js';
import { config } from '#lib/server/config.js';
import { getDb, migrateOnBoot } from '#lib/server/db/index.js';
import { turnOnIncrementalVacuum } from '#lib/server/db/care.js';
import { applyDateTimePrefs } from '#lib/server/platform/datetime-prefs.js';
import {
	isForeignWrite,
	isGuestOnlyPath,
	isApiV1Path,
	isPublicPath,
	normalizePath
} from '#lib/server/security/routes.js';
import { randomBytes } from 'node:crypto';
import { cspFor, mergeKitScriptSrc } from '#lib/server/security/csp.js';
import { HSTS_SECONDS, leavingHttps } from '#lib/server/panel/panel-domain.js';
import { fixedHeaders, pageCaching } from '#lib/server/security/headers.js';
import { sessionRounds, whileWatched } from '#lib/server/platform/sse.js';
import { busyError, handleBusy } from '#lib/server/platform/busy.js';
import { reportFailure } from '#lib/server/platform/request-error.js';
import { parseTheme, THEME_COOKIE } from '#lib/server/panel/theme.js';
import { startSampler } from '#lib/server/host/metrics.js';
import { startContainerSites } from '#lib/server/sites/container-sites.js';
import { applyCaddyOnBoot, applyVpnOnBoot, keepCaddyLoaded } from '#lib/server/caddy/load.js';
import { syncRegistries } from '#lib/server/docker/registry-accounts.js';
import { applyVpnSaid } from '#lib/server/vpn/apply.js';
import { syncTasksOnBoot } from '#lib/server/host/tasks.js';
import { checkSettings, getSetting, setSetting } from '#lib/server/settings.js';
import { watchLoopDelay } from '#lib/shared/node/self-usage.js';
import { startScheduler } from '#lib/server/platform/scheduler.js';
import { tellDowntime } from '#lib/server/notify/downtime.js';
import { dbLedger } from '#lib/server/platform/schedule-ledger.js';
import { requestWindow } from '#lib/server/panel/self-stats.js';
import { startSelfSampler } from '#lib/server/panel/self.js';
import {
	closeInterruptedRuns,
	ensureDefaultRepoOnBoot,
	registerSchedules,
	sweepBackupLeftovers,
	sweepRestoreFolders
} from '#lib/server/backup/backups.js';
import { startSchedules } from '#lib/server/panel/schedules.js';
import { startNotifications } from '#lib/server/notify/index.js';
import { startUpdateChecks } from '#lib/server/panel/updates.js';
import { loginPath } from '#lib/server/auth/next-page.js';
import { apiAuth } from '#lib/server/api/auth.js';
import { registerMaintenance } from '#lib/server/panel/maintenance.js';
import { flushGuests } from '#lib/server/platform/audit-guest.js';
import { answerSiteAuth } from '#lib/server/sites/site-password.js';
import { SITE_AUTH_PATH } from '../server/site-rule.mjs';
import { setJobStore, untilDone } from '#lib/server/platform/jobs.js';
import { dbJobStore, interruptOnBoot } from '#lib/server/platform/job-store.js';
import { onDisk } from '#lib/server/db/durable.js';
import { endInterruptedPause, endInterruptedStarts } from '#lib/server/backup/backup-pause.js';
import { endInterruptedRestoreOnBoot } from '#lib/server/backup/restore-journal.js';
import { recoverSwaps } from '#lib/server/docker/container-swap.js';
import { sweepChallenges } from '#lib/server/dns/acme.js';
import { currentProvider } from '#lib/server/dns/provider.js';
import { finishUpgrade } from '#lib/server/databases/database-upgrade.js';
import { answers, rebuildDatabase, syncDataVolumes } from '#lib/server/databases/containers.js';
import { getDatabase } from '#lib/server/databases/rows.js';
import { settlePendingDatabases } from '#lib/server/databases/changes.js';
import { sweepRdbRestores } from '#lib/server/databases/load.js';
import { deployHooks } from '#lib/server/apps/deploy-jobs.js';
import { purgeAfterDeploy } from '#lib/server/dns/purge.js';
import { recoverStoreUpdates } from '#lib/server/store/update.js';
import {
	deployEnded,
	deployLeftUnfinished,
	noteCutDeploys,
	tendRecoveries
} from '#lib/server/apps/deploy-recovery.js';
import { setAsidePorts } from '#lib/server/host/host-ports.js';
import { resumeStandbys } from '#lib/server/apps/standby.js';
import { tendStandbys } from '#lib/server/apps/standby-tend.js';
import { agentAnswers } from '#lib/server/agent/answers.js';
import { resumeQueueOnBoot } from '#lib/server/platform/job-queue.js';
// registers its queue handler: queued pushes start again after a restart
import '#lib/server/apps/deploy-hooks.js';
/** The sign-ins that have an event stream open: asked about together (sse.ts). */
const openStreams = sessionRounds((ids) => sessionsOpen(ids));

// A trial start of a new release before it goes live (install.sh): its migrations run on a copy of
// the database and it answers /api/health; nothing that reaches outside starts (no scheduler, no
// Caddy or VPN apply, no samplers or notifications), the live panel keeps doing all of that.
const preflight = process.env.ATC_PREFLIGHT === '1';
if (!building && preflight) {
	migrateOnBoot();
	log.info('trial start: migrations done, background work left to the live panel');
}
if (!building && !preflight) {
	migrateOnBoot();
	// once per install: before any request is served, so the rewrite holds nobody up
	const vacuumMs = turnOnIncrementalVacuum(getDb());
	if (vacuumMs !== null) log.info({ ms: vacuumMs }, 'database incremental vacuum turned on');
	applyDateTimePrefs();
	void pruneLoginAttempts().catch(() => undefined);
	ensureSetupToken();
	watchLoopDelay();
	startSelfSampler();
	startSampler();
	closeInterruptedRuns();
	noteCutDeploys();
	const kept = resumeStandbys();
	if (kept) log.warn({ apps: kept }, 'deploy: visitors stay with the stand-ins of these apps');
	deployHooks.finished.push((target, _name, outcome, id) => {
		if (outcome.status === 'ok') void purgeAfterDeploy(target, id);
		if (target !== 'app') return;
		deployEnded(id, outcome);
		deployLeftUnfinished(id, outcome);
		if (setAsidePorts().length) void tendStandbys();
	});
	const ended = sessionsFollowScheme(config.SESSION_SECURE);
	if (ended) log.info({ ended }, 'the panel moved to HTTPS: sessions of plain http ended');
	interruptOnBoot();
	setJobStore(dbJobStore());
	const agentUp = agentAnswers();
	void agentUp
		.then(() => resumeQueueOnBoot())
		.catch((err: unknown) => log.error({ err }, 'the queued work was not started again'));
	registerSchedules();
	void ensureDefaultRepoOnBoot();
	startSchedules();
	startNotifications();
	startUpdateChecks();
	registerMaintenance();
	// what was only counted for requests without a session is written before the panel stops
	process.once('SIGTERM', () => {
		try {
			flushGuests(Date.now(), getDb(), true);
		} catch (err) {
			log.warn({ err }, 'the counts of refused sign-ins were not written');
		}
	});
	const tick = getSetting('scheduler_tick');
	tellDowntime(tick ? new Date(tick) : null);
	startScheduler(
		{
			load: () => {
				const at = getSetting('scheduler_tick');
				return at ? new Date(at) : null;
			},
			save: (at) => setSetting('scheduler_tick', at.toISOString())
		},
		dbLedger()
	);
	if (process.env.NODE_ENV === 'production') {
		if (isSetupDone()) {
			void keepCaddyLoaded();
			void applyVpnOnBoot(async () => {
				const problem = await applyVpnSaid();
				if (problem) log.warn({ problem }, 'vpn: applied at the start, and not all of it stands');
			});
			void syncTasksOnBoot();
			void endInterruptedRestoreOnBoot().catch((err: unknown) =>
				log.error({ err }, 'restore: a restore cut short was not taken back')
			);
			// after a restore or a move the agent's copy of the logins is another server's or missing
			void applyCaddyOnBoot(() => syncRegistries(), undefined, 'image registry accounts');
			void agentUp
				.then(() => endInterruptedPause())
				.catch((err: unknown) => log.error({ err }, 'backup: stopped apps not started again'));
			void agentUp
				.then(() => endInterruptedStarts())
				.catch((err: unknown) =>
					log.error({ err }, 'backup: databases started for their dump not stopped')
				);
			void agentUp
				.then(() => sweepRestoreFolders())
				.then(
					(r) =>
						r.removed.length + r.adopted.length > 0 && log.warn(r, 'opened backups put in order'),
					(err: unknown) => log.warn({ err }, 'opened backups not looked at')
				);
			void agentUp
				.then(() => endInterruptedPersists())
				.then(
					(apps) =>
						apps.length > 0 && log.warn({ apps }, 'apps stopped for a kept path started again'),
					(err: unknown) => log.error({ err }, 'apps stopped for a kept path not started again')
				);
			// files of sites whose delete was cut: no delete of before this start is still going
			void agentUp
				.then(() => sweepSiteLeftovers())
				.then(
					(r) => r.removed.length + r.failed.length > 0 && log.warn(r, 'files of deleted sites'),
					(err: unknown) => log.warn({ err }, 'files of deleted sites not looked at')
				);
			// archives uploaded for a deploy that never began: no job of before this start is left
			void agentUp
				.then(() => sweepDeployUploads())
				.then(
					(n) => n > 0 && log.warn({ files: n }, 'deploy archives nothing waits for removed'),
					(err: unknown) => log.warn({ err }, 'deploy archives not swept')
				);
			// half dumps and whole copies of SQLite files of a backup the panel ended in
			void agentUp
				.then(() => sweepBackupLeftovers())
				.then(
					(gone) => gone.length > 0 && log.warn({ gone }, 'backup: leftovers of a cut run removed'),
					(err: unknown) => log.warn({ err }, 'backup: leftovers of a cut run not removed')
				);
			// a database of before 1.33.1 may have its data in another volume than its record names
			void agentUp
				.then(() => syncDataVolumes())
				.then(
					(n) => n > 0 && log.warn({ databases: n }, 'databases: records now name their volume'),
					(err: unknown) => log.warn({ err }, 'databases: the volumes could not be read')
				);
			// the copy a restore of a key/value store was loading when the panel ended
			void agentUp
				.then(() => sweepRdbRestores())
				.then(
					(n) => n > 0 && log.warn({ copies: n }, 'databases: copies of a cut restore removed'),
					(err: unknown) => log.warn({ err }, 'databases: copies of a cut restore not removed')
				);
			void agentUp
				.then(() =>
					recoverSwaps(undefined, {
						finishUpgrade,
						answers: (name) => answers({ containerName: name }),
						// the record still names the old volume and image: the version change never finished
						rebuild: async (u) => {
							const row = getDatabase(u.database);
							if (!row) throw new Error(`database ${u.database} has no record`);
							await untilDone(() => rebuildDatabase(row));
						}
					})
				)
				.catch((err: unknown) =>
					log.warn({ err }, 'docker: interrupted container replacements not checked')
				)
				// once the containers are the ones that stay: a change of names or of the password
				// that the panel's end cut gets the record the database itself takes
				.then(() => settlePendingDatabases())
				.then(
					(n) => n > 0 && log.warn({ databases: n }, 'databases: cut changes settled'),
					(err: unknown) => log.warn({ err }, 'databases: cut changes not settled')
				);
			// a setting this release cannot read is named once, here, and on the home page
			try {
				checkSettings();
			} catch (err) {
				log.warn({ err }, 'settings: the stored settings could not be checked');
			}
			// an update of a store app the panel's end cut: back to the version from before it
			try {
				const back = recoverStoreUpdates();
				if (back.length) log.warn({ apps: back.length }, 'store: cut updates are put back');
			} catch (err) {
				log.warn({ err }, 'store: cut updates not put back');
			}
			void tendStandbys();
			void tendRecoveries().catch((err: unknown) =>
				log.error({ err }, 'deploy: interrupted deploys not recovered')
			);
			// no order runs yet: every validation record still written down outlived its order
			void Promise.resolve()
				.then(() => sweepChallenges(currentProvider()))
				.then(
					(n) => n > 0 && log.warn({ records: n }, 'dns: validation records of cut orders removed'),
					(err: unknown) => log.warn({ err }, 'dns: validation records of cut orders not removed')
				);
		}
		// not only after the setup: the first container site may come before the panel starts again
		startContainerSites();
	}
}

// The locale cookie is written here (not by paraglide in the browser) so `secure` follows SESSION_SECURE.
const handleParaglide: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ request, locale }) => {
		if (event.cookies.get(cookieName) !== locale) {
			setReadableCookie(event.cookies, cookieName, locale, cookieMaxAge);
		}
		return resolve(
			{ ...event, request },
			{
				transformPageChunk: ({ html }) =>
					html
						.replace('%paraglide.lang%', locale)
						.replace('%paraglide.dir%', getTextDirection(locale))
			}
		);
	});

const PRELOADED_FONT = /\/inter-latin(-ext)?-wght-normal\.[\w-]+\.woff2$/;

const handleThemeAndHeaders: Handle = async ({ event, resolve }) => {
	const theme = parseTheme(event.cookies.get(THEME_COOKIE));
	event.locals.theme = theme;
	const nonce = randomBytes(16).toString('base64');
	const response = await resolve(event, {
		transformPageChunk: ({ html }) =>
			html.replace('%theme.class%', theme === 'dark' ? 'dark' : '').replace('%csp.nonce%', nonce),
		// the text font comes with the page: arriving after the first paint it re-measured tables and
		// moved their rows (Turkish needs the latin-ext file too)
		preload: ({ type, path }) =>
			type === 'js' || type === 'css' || (type === 'font' && PRELOADED_FONT.test(path))
	});
	const headers = response.headers;
	headers.set(
		'Content-Security-Policy',
		mergeKitScriptSrc(cspFor(event.url.host, nonce), headers.get('Content-Security-Policy'))
	);
	const hsts = event.url.protocol === 'https:' ? (leavingHttps() ? 0 : HSTS_SECONDS) : null;
	for (const [name, value] of Object.entries(fixedHeaders(hsts))) headers.set(name, value);
	// `locals.user` was settled by handleAuth, which ran inside `resolve`
	const caching = pageCaching({
		signedIn: Boolean(event.locals.user),
		contentType: headers.get('content-type'),
		cacheControl: headers.get('cache-control')
	});
	if (caching) headers.set('Cache-Control', caching);
	return response;
};

/**
 * A form that the page itself sends follows no redirect: it reads the answer as its own kind of
 * JSON. Sent to the sign-in page with a plain one, a click after the session had ended said that
 * the request could not be sent (audit 2026-12-26).
 */
function redirectTo(location: string, request?: Request): Response {
	if (request?.method === 'POST' && request.headers.has('x-sveltekit-action'))
		return new Response(JSON.stringify({ type: 'redirect', status: 303, location }), {
			headers: { 'content-type': 'application/json', 'Cache-Control': 'no-store' }
		});
	return new Response(null, { status: 303, headers: { location, 'Cache-Control': 'no-store' } });
}

const handleAuth: Handle = async ({ event, resolve }) => {
	if (isApiV1Path(event.url.pathname)) return apiAuth(event) ?? resolve(event);
	// SvelteKit checks form posts only; a JSON body is refused here too
	if (isForeignWrite(event.request, event.url.origin, config.SESSION_SECURE))
		return new Response(JSON.stringify({ message: 'Cross-site request refused' }), {
			status: 403,
			headers: { 'content-type': 'application/json' }
		});
	const { token, old } = readSessionCookie(event.cookies);
	const { pathname } = event.url;
	// what server/index.mjs asks for an open terminal; its answer does not reach the browser's cookies
	const own = normalizePath(pathname).startsWith('/api/terminal/');
	// over plain http a session counts only where it was opened (sessions.ts)
	const boundTo = config.SESSION_SECURE || building ? undefined : event.getClientAddress();
	const valid = building ? null : validateSession(token, undefined, undefined, !own, boundTo);
	// under the name of before the `__Host-` prefix only a session of before then is taken
	const found = valid && old && !knewOldName(valid.session.createdAt) ? null : valid;
	event.locals.user = found?.user ?? null;
	event.locals.session = found?.session ?? null;
	// the session is open, only not from here: its cookie stays, for the address it was opened at
	const elsewhere = !found && boundTo !== undefined && openedElsewhere(token, boundTo);
	if (token && !found && !elsewhere) clearSessionCookie(event.cookies);
	if (token && found && (found.touched || old))
		setSessionCookie(event.cookies, token, new Date(found.session.expiresAt));

	if (!found && !isPublicPath(pathname)) {
		if (normalizePath(pathname).startsWith('/api/')) {
			return new Response(JSON.stringify({ error: 'unauthorized' }), {
				status: 401,
				headers: { 'content-type': 'application/json' }
			});
		}
		// Before the first user exists everything leads to the wizard.
		if (!isSetupDone()) return redirectTo(localizeHref('/setup'));
		const fromPage = event.request.headers.has('x-sveltekit-action');
		const next =
			event.request.method === 'GET' ? pathname + event.url.search : fromPage ? pathname : '/';
		return redirectTo(loginPath(next, elsewhere), event.request);
	}
	if (found && isGuestOnlyPath(pathname)) return redirectTo(localizeHref('/'));
	// page data the browser asks for while moving between pages: given up, its work stops too
	const run = () =>
		event.isDataRequest && event.request.method === 'GET'
			? asPageRead(event.request.signal, () => resolve(event))
			: resolve(event);
	const response = await (found ? asOrigin(found.session.id, run) : run());
	if (!found || !response.body) return response;
	if (!response.headers.get('content-type')?.startsWith('text/event-stream')) return response;
	const { id } = found.session;
	return new Response(
		whileWatched(response.body, (end) => openStreams.watch(id, end)),
		response
	);
};

/**
 * Caddy asks here before it serves anything of a site that has a password (site-password.ts). It
 * is no page of the panel and takes no part in anything of it: no session, no language or theme
 * cookie (the answer goes to the visitor of the site as it is), no timing among the panel's pages.
 */
const handleSiteAuth: Handle = ({ event, resolve }) =>
	event.url.pathname === SITE_AUTH_PATH
		? answerSiteAuth(event.request, event.getClientAddress())
		: resolve(event);

/** Times every page and REST API answer for the Server page (streams are left out). */
const handleTiming: Handle = async ({ event, resolve }) => {
	const t = performance.now();
	const response = await resolve(event);
	requestWindow(event.url.pathname, response.headers.get('content-type'))?.add(
		performance.now() - t
	);
	return response;
};

/** What a request changed (a setting, a user, an ended session) is on the disk before it is confirmed. */
const handleDurable: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	if (!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method)) await onDisk();
	return response;
};

export const handle: Handle = sequence(
	handleSiteAuth,
	handleTiming,
	handleDurable,
	handleBusy,
	handleParaglide,
	handleThemeAndHeaders,
	handleAuth
);

/** A page read the browser gave up on fails on purpose: nothing to log. Other crashes are logged. */
export const handleError: HandleServerError = (caught) => {
	if (caught.kind !== 'unknown' || caught.event.request.signal.aborted) return;
	// not a crash: the user is told to try again in a moment, the answer becomes a 503 (handleBusy)
	const busy = busyError(caught.error, caught.event);
	if (busy) return busy;
	return reportFailure(caught.error, caught.event, log);
};
