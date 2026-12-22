import { building } from '$app/env';
import { sequence, type Handle, type HandleServerError } from '@sveltejs/kit/hooks';
import { asOrigin, asPageRead } from '#lib/server/page-read.js';
import { log } from '#lib/server/log.js';
import {
	cookieMaxAge,
	cookieName,
	getTextDirection,
	localizeHref
} from '#lib/paraglide/runtime.js';
import { paraglideMiddleware } from '#lib/paraglide/server.js';
import { SESSION_COOKIE, sessionOpen, validateSession } from '#lib/server/auth/sessions.js';
import { clearSessionCookie, setSessionCookie } from '#lib/server/auth/cookies.js';
import { pruneLoginAttempts } from '#lib/server/auth/login.js';
import { ensureSetupToken } from '#lib/server/auth/setup.js';
import { isSetupDone } from '#lib/server/auth/users.js';
import { config } from '#lib/server/config.js';
import { getDb, migrateOnBoot } from '#lib/server/db/index.js';
import { turnOnIncrementalVacuum } from '#lib/server/db/care.js';
import { applyDateTimePrefs } from '#lib/server/datetime-prefs.js';
import {
	isForeignWrite,
	isGuestOnlyPath,
	isApiV1Path,
	isPublicPath,
	normalizePath
} from '#lib/server/security/routes.js';
import { randomBytes } from 'node:crypto';
import { cspFor, mergeKitScriptSrc } from '#lib/server/security/csp.js';
import { HSTS_SECONDS, leavingHttps } from '#lib/server/panel-domain.js';
import { whileOpen } from '#lib/server/sse.js';
import { busyError, handleBusy } from '#lib/server/busy.js';
import { parseTheme, THEME_COOKIE } from '#lib/server/theme.js';
import { startSampler } from '#lib/server/metrics.js';
import { startContainerSites } from '#lib/server/container-sites.js';
import { applyCaddyOnBoot, applyVpnOnBoot } from '#lib/server/sites.js';
import { syncRegistries } from '#lib/server/registry-accounts.js';
import { applyVpn } from '#lib/server/vpn/apply.js';
import { syncTasksOnBoot } from '#lib/server/tasks.js';
import { getSetting, setSetting } from '#lib/server/settings.js';
import { watchLoopDelay } from '#lib/shared/node/self-usage.js';
import { startScheduler } from '#lib/server/scheduler.js';
import { tellDowntime } from '#lib/server/notify/downtime.js';
import { dbLedger } from '#lib/server/schedule-ledger.js';
import { requestWindow } from '#lib/server/self-stats.js';
import { startSelfSampler } from '#lib/server/self.js';
import {
	closeInterruptedRuns,
	ensureDefaultRepoOnBoot,
	registerSchedules
} from '#lib/server/backups.js';
import { startNotifications } from '#lib/server/notify/index.js';
import { startUpdateChecks } from '#lib/server/updates.js';
import { loginPath } from '#lib/server/auth/next-page.js';
import { apiAuth } from '#lib/server/api/auth.js';
import { registerMaintenance } from '#lib/server/maintenance.js';
import { setJobStore, untilDone } from '#lib/server/jobs.js';
import { dbJobStore, interruptOnBoot } from '#lib/server/job-store.js';
import { onDisk } from '#lib/server/db/durable.js';
import { endInterruptedPause } from '#lib/server/backup-pause.js';
import { endInterruptedRestoreOnBoot } from '#lib/server/restore-journal.js';
import { recoverSwaps } from '#lib/server/container-swap.js';
import { finishUpgrade } from '#lib/server/database-upgrade.js';
import { answers, getDatabase, rebuildDatabase } from '#lib/server/databases.js';
import { deployHooks } from '#lib/server/deploy-jobs.js';
import { deployEnded, noteCutDeploys, tendRecoveries } from '#lib/server/deploy-recovery.js';
import { resumeQueueOnBoot } from '#lib/server/job-queue.js';
// registers its queue handler: queued pushes start again after a restart
import '#lib/server/deploy-hooks.js';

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
	deployHooks.finished.push((target, _name, outcome, id) => {
		if (target === 'app') deployEnded(id, outcome);
	});
	interruptOnBoot();
	setJobStore(dbJobStore());
	resumeQueueOnBoot();
	registerSchedules();
	void ensureDefaultRepoOnBoot();
	startNotifications();
	startUpdateChecks();
	registerMaintenance();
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
			void applyCaddyOnBoot();
			void applyVpnOnBoot(() => applyVpn());
			void syncTasksOnBoot();
			void endInterruptedRestoreOnBoot().catch((err: unknown) =>
				log.error({ err }, 'restore: a restore cut short was not taken back')
			);
			// after a restore or a move the agent's copy of the logins is another server's or missing
			void applyCaddyOnBoot(() => syncRegistries(), undefined, 'image registry accounts');
			void endInterruptedPause().catch((err: unknown) =>
				log.error({ err }, 'backup: stopped apps not started again')
			);
			void recoverSwaps(undefined, {
				finishUpgrade,
				answers: (name) => answers({ containerName: name }),
				// the record still names the old volume and image: the version change never finished
				rebuild: async (u) => {
					const row = getDatabase(u.database);
					if (!row) throw new Error(`database ${u.database} has no record`);
					await untilDone(() => rebuildDatabase(row));
				}
			}).catch((err: unknown) =>
				log.warn({ err }, 'docker: interrupted container replacements not checked')
			);
			void tendRecoveries().catch((err: unknown) =>
				log.error({ err }, 'deploy: interrupted deploys not recovered')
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
			event.cookies.set(cookieName, locale, {
				path: '/',
				httpOnly: false,
				sameSite: 'lax',
				secure: config.SESSION_SECURE,
				maxAge: cookieMaxAge
			});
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
	if (event.url.protocol === 'https:')
		headers.set('Strict-Transport-Security', `max-age=${leavingHttps() ? 0 : HSTS_SECONDS}`);
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	headers.set('X-Frame-Options', 'DENY');
	headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	return response;
};

function redirectTo(location: string): Response {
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
	const token = event.cookies.get(SESSION_COOKIE);
	const { pathname } = event.url;
	// what server/index.mjs asks for an open terminal; its answer does not reach the browser's cookies
	const own = normalizePath(pathname).startsWith('/api/terminal/');
	const found = building ? null : validateSession(token, undefined, undefined, !own);
	event.locals.user = found?.user ?? null;
	event.locals.session = found?.session ?? null;
	if (token && !found) clearSessionCookie(event.cookies);
	if (token && found?.touched)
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
		const next = event.request.method === 'GET' ? pathname + event.url.search : '/';
		return redirectTo(loginPath(next));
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
		whileOpen(response.body, () => sessionOpen(id)),
		response
	);
};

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
	log.error({ err: caught.error, path: caught.event.url.pathname }, 'request failed');
};
