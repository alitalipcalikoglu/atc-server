// The REST API, v1: one table of endpoints. Writes run the very form actions the pages post to
// (same checks, same jobs, same audit lines, with "API: <key name>" as the actor); reads return the
// fields documented by the zod schemas below, from which /api/v1/openapi.json is made.
import { errMessage } from '#lib/shared/error-message.js';
import { log } from '#lib/server/log.js';
import { API_PAGE_DEFAULT, API_PAGE_MAX, Paged } from '#lib/server/api/http.js';
import type { RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { deployAction } from '#lib/server/apps/release-actions.js';
import { processAction } from '#lib/server/apps/app-actions.js';
import { appProcesses } from '#lib/server/apps/app-runtime.js';
import { appsPage, getApp, type listApps } from '#lib/server/apps/apps.js';
import { runAction } from '#lib/server/backup/backup-actions.js';
import { describeRepo, listRepos } from '#lib/server/backup/backup-repos.js';
import { listRuns } from '#lib/server/backup/backup-runs.js';
import { containerActionAction } from '#lib/server/docker/docker-actions.js';
import { shownContainers } from '#lib/server/docker/docker.js';
import { getJob, JOB_MAX_LINES } from '#lib/server/platform/jobs.js';
import { serviceActionHandler } from '#lib/server/host/service-form.js';
import { listServices } from '#lib/server/host/system.js';
import { checkAction, startAction } from '#lib/server/panel/update-actions.js';
import { peekUpdate } from '#lib/server/panel/updates.js';
import {
	alertsOut,
	figuresOut,
	ownAlerts,
	ownFigures,
	ownUpdate,
	updateOut
} from '#lib/server/servers/figures.js';
import { unitName } from '#lib/shared/agent/ops.js';
import { getSite, sitesPage } from '#lib/server/sites/sites.js';
import { parseDomains, type listSites } from '#lib/server/sites/site-rows.js';
import { deploySiteAction } from '#lib/server/sites/site-actions.js';
import { actionResult, ApiFailure, runFormAction, type Endpoint } from './endpoint.js';
import { DATABASE_ENDPOINTS } from './database-endpoints.js';

/** A name in the address: of an app, a site, a container (id or name) or a job. */
const id = z
	.object({
		id: z
			.string()
			.min(1)
			.max(200)
			.regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
	})
	.strict();
/** The page of a list endpoint; the answer says the total in X-Total-Count. */
export const pageQuery = z
	.object({
		limit: z.coerce.number().int().min(1).max(API_PAGE_MAX).default(API_PAGE_DEFAULT),
		offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
	})
	.strict();
const nullable = <T extends z.ZodType>(t: T) => t.nullable();

const siteOut = z.object({
	id: z.string(),
	name: z.string(),
	kind: z.enum(['static', 'proxy', 'app', 'container']),
	domains: z.array(z.string()),
	enabled: z.boolean(),
	appId: nullable(z.string())
});
const appOut = z.object({
	id: z.string(),
	name: z.string(),
	port: z.number(),
	release: nullable(z.string()),
	/** False when pm2 could not be asked: `process` is null then without saying the app has none. */
	processKnown: z.boolean(),
	process: nullable(
		z.object({
			status: z.string(),
			instances: z.number(),
			restarts: z.number(),
			cpuPct: z.number(),
			memoryBytes: z.number(),
			uptimeMs: nullable(z.number())
		})
	)
});
const containerOut = z.object({
	id: z.string(),
	name: z.string(),
	image: z.string(),
	state: z.string(),
	status: z.string(),
	composeProject: nullable(z.string())
});

const sitesOut = (q: { limit: number; offset: number }) => {
	const { rows, total } = sitesPage(q);
	return new Paged(rows.map(siteJson), total);
};
function siteJson(r: ReturnType<typeof listSites>[number]): z.infer<typeof siteOut> {
	return {
		id: r.id,
		name: r.name,
		kind: r.kind,
		domains: parseDomains(r),
		enabled: r.enabled,
		appId: r.appId
	};
}
async function appsOut(
	rows: readonly ReturnType<typeof listApps>[number][]
): Promise<z.infer<typeof appOut>[]> {
	// pm2 did not answer: said in every row, so that a client does not read "no process" as
	// "the app is down"
	const procs = await appProcesses(rows.map((a) => a.id)).catch((err: unknown) => {
		log.warn({ err: errMessage(err) }, 'api: the processes of the apps could not be read');
		return null;
	});
	return rows.map((a) => {
		const p = procs?.get(a.id) ?? null;
		return {
			processKnown: procs !== null,
			id: a.id,
			name: a.name,
			port: a.port,
			release: a.currentRelease ? (a.currentRelease.split('/').pop() ?? null) : null,
			process: p
				? {
						status: p.status,
						instances: p.instances,
						restarts: p.restarts,
						cpuPct: p.cpuPct,
						memoryBytes: p.memoryBytes,
						uptimeMs: p.uptimeMs
					}
				: null
		};
	});
}
const notFound = (what: string): never => {
	throw new ApiFailure(404, `${what} not found`);
};

/**
 * A write names its record first. The page's own action sends a browser back to the list when the
 * record is not there, which told a program "forbidden" for a name it had only misspelled.
 */
const knownApp = (name: string): void => void (getApp(name) ?? notFound('app'));
const staticSite = (name: string): void => {
	const row = getSite(name) ?? notFound('site');
	// only a static site has releases of its own; any other one is deployed as its app
	if (row.kind !== 'static') throw new ApiFailure(409, 'not_a_static_site');
};

const appAction = (action: 'start' | 'stop' | 'restart' | 'reload'): Endpoint => ({
	method: 'POST',
	path: `/apps/{id}/${action}`,
	scope: 'apps:write',
	summary: `${action[0].toUpperCase()}${action.slice(1)} the app's processes`,
	params: id,
	response: actionResult,
	handle: ({ event, params }) => {
		knownApp(params.id);
		return runFormAction(event, processAction, `/apps/${params.id}`, params, {
			id: params.id,
			action
		});
	}
});
const containerAction = (action: 'start' | 'stop' | 'restart'): Endpoint => ({
	method: 'POST',
	path: `/containers/{id}/${action}`,
	scope: 'docker:write',
	summary: `${action[0].toUpperCase()}${action.slice(1)} a container (id or name)`,
	params: id,
	response: actionResult,
	handle: ({ event, params }) =>
		runFormAction(event, containerActionAction, '/docker', {}, { id: params.id, action })
});

/** As the list names them: a target or a timer is no service, and could turn the server off. */
const serviceName = z.object({ name: unitName.regex(/^[^/]+\.service$/) }).strict();
const serviceVerb = (verb: 'start' | 'stop' | 'restart'): Endpoint => ({
	method: 'POST',
	path: `/services/{name}/${verb}`,
	scope: 'services:write',
	summary: `${verb[0].toUpperCase()}${verb.slice(1)} a service of the system`,
	params: serviceName,
	response: actionResult,
	handle: ({ event, params }) =>
		runFormAction(event, serviceActionHandler, '/server', {}, { unit: params.name, verb })
});

/**
 * Looks for a newer release and starts it. `version`: only this one; another panel that updates its
 * servers one after the other names the one that proved well on the first of them.
 */
async function updatePanel(event: RequestEvent, version: string | undefined): Promise<unknown> {
	await runFormAction(event, checkAction, '/settings', {}, {});
	const peek = peekUpdate();
	if (!peek?.latest || !peek.updateAvailable) throw new ApiFailure(409, 'up_to_date');
	if (version !== undefined && peek.latest.version !== version)
		throw new ApiFailure(409, 'other_version');
	return runFormAction(event, startAction, '/settings', {}, { tag: peek.latest.tag });
}

export const ENDPOINTS: Endpoint[] = [
	{
		method: 'GET',
		path: '/server',
		scope: 'server:read',
		summary: 'The server: version, host name and the latest usage figures',
		response: figuresOut,
		handle: async ({ event }) => ({
			...(await ownFigures()),
			scopes: event.locals.apiKey?.scopes ?? []
		})
	},
	{
		method: 'GET',
		path: '/server/update',
		scope: 'server:read',
		summary: 'The version of the panel, the newest one known and the last update',
		response: updateOut,
		handle: () => ownUpdate()
	},
	{
		method: 'POST',
		path: '/server/update',
		scope: 'server:write',
		summary: 'Update the panel to the newest release, once nothing runs that would be cut',
		body: z.object({ version: z.string().min(1).max(40).optional() }).strict(),
		response: actionResult,
		handle: ({ event, body }) => updatePanel(event, body.version as string | undefined)
	},
	{
		method: 'GET',
		path: '/alerts',
		scope: 'alerts:read',
		summary: 'The open alerts, newest first',
		response: alertsOut,
		handle: () => ownAlerts()
	},
	{
		method: 'GET',
		path: '/sites',
		query: pageQuery,
		paged: true,
		scope: 'sites:read',
		summary: 'Every site',
		response: z.array(siteOut),
		handle: ({ query }) => sitesOut(query as { limit: number; offset: number })
	},
	{
		method: 'GET',
		path: '/sites/{id}',
		scope: 'sites:read',
		summary: 'One site',
		params: id,
		response: siteOut,
		handle: ({ params }) => {
			const row = getSite(params.id);
			return row ? siteJson(row) : notFound('site');
		}
	},
	{
		method: 'POST',
		path: '/sites/{id}/deploy',
		scope: 'sites:write',
		summary: 'Deploy a static site from its Git source; answers with the job id',
		params: id,
		response: actionResult,
		handle: ({ event, params }) => {
			staticSite(params.id);
			return runFormAction(event, deploySiteAction, `/sites/${params.id}`, params, {});
		}
	},
	{
		method: 'GET',
		path: '/apps',
		query: pageQuery,
		paged: true,
		scope: 'apps:read',
		summary: 'Every app with its processes',
		response: z.array(appOut),
		handle: async ({ query }) => {
			// only the page's apps are read, and only their processes asked for
			const { rows, total } = appsPage(query as { limit: number; offset: number });
			return new Paged(await appsOut(rows), total);
		}
	},
	{
		method: 'GET',
		path: '/apps/{id}',
		scope: 'apps:read',
		summary: 'One app with its processes',
		params: id,
		response: appOut,
		handle: async ({ params }) => {
			const row = getApp(params.id);
			return row ? ((await appsOut([row]))[0] ?? notFound('app')) : notFound('app');
		}
	},
	{
		method: 'POST',
		path: '/apps/{id}/deploy',
		scope: 'apps:write',
		summary: 'Deploy an app from its Git source; answers with the job id',
		params: id,
		response: actionResult,
		handle: ({ event, params }) => {
			knownApp(params.id);
			return runFormAction(event, deployAction, `/apps/${params.id}`, params, {});
		}
	},
	appAction('start'),
	appAction('stop'),
	appAction('restart'),
	appAction('reload'),
	{
		method: 'GET',
		path: '/containers',
		query: pageQuery,
		paged: true,
		scope: 'docker:read',
		summary: 'Every Docker container',
		response: z.array(containerOut),
		handle: async () =>
			(await shownContainers()).map((c) => ({
				id: c.id,
				name: c.name,
				image: c.image,
				state: c.state,
				status: c.status,
				composeProject: c.composeProject
			}))
	},
	containerAction('start'),
	containerAction('stop'),
	containerAction('restart'),
	{
		method: 'GET',
		path: '/services',
		scope: 'services:read',
		summary: 'Every service of the system',
		response: z.array(
			z.object({
				name: z.string(),
				description: z.string(),
				active: z.string(),
				enabled: z.string()
			})
		),
		handle: async () =>
			(await listServices()).map((s) => ({
				name: s.name,
				description: s.description,
				active: s.active,
				enabled: s.enabled
			}))
	},
	serviceVerb('start'),
	serviceVerb('stop'),
	serviceVerb('restart'),
	...DATABASE_ENDPOINTS,
	{
		method: 'GET',
		path: '/backups',
		scope: 'backups:read',
		summary: 'Backup repositories and the latest runs',
		response: z.object({
			repos: z.array(z.object({ id: z.string(), name: z.string(), target: z.string() })),
			runs: z.array(
				z.object({
					id: z.number(),
					kind: z.string(),
					repoId: nullable(z.string()),
					status: z.string(),
					startedAt: z.string(),
					finishedAt: nullable(z.string()),
					bytes: z.number()
				})
			)
		}),
		handle: () => ({
			repos: listRepos().map((r) => ({
				id: r.id,
				name: r.name,
				target: describeRepo(r.spec).target
			})),
			runs: listRuns(20).map((r) => ({
				id: r.id,
				kind: r.kind,
				repoId: r.repoId,
				status: r.status,
				startedAt: r.startedAt,
				finishedAt: r.finishedAt,
				bytes: r.bytes
			}))
		})
	},
	{
		method: 'POST',
		path: '/backups/run',
		scope: 'backups:write',
		summary: 'Back up now, to the given repositories or to all; answers with the job id',
		body: z.object({ repos: z.array(z.string().max(64)).max(50).optional() }).strict(),
		response: actionResult,
		handle: ({ event, body }) => {
			const known = listRepos().map((r) => r.id);
			const repos = (body.repos as string[] | undefined) ?? known;
			// a name that is no repository was left out in silence and the backup went to the
			// rest: the caller believed all of them were written
			const unknown = repos.filter((r) => !known.includes(r));
			if (unknown.length > 0)
				throw new ApiFailure(400, 'invalid_body', {
					repos: `unknown repositories: ${unknown.join(', ')}`
				});
			return runFormAction(event, runAction, '/backups', {}, { repos: repos.join(',') });
		}
	},
	{
		method: 'GET',
		path: '/jobs/{id}',
		scope: 'jobs:read',
		summary: 'A job: its state and its log lines from `after` on',
		params: id,
		query: z.object({ after: z.coerce.number().int().min(0).max(1e9).optional() }).strict(),
		response: z.object({
			id: z.string(),
			kind: z.string(),
			status: z.enum(['running', 'ok', 'failed']),
			startedAt: z.string(),
			finishedAt: nullable(z.string()),
			error: nullable(z.string()),
			/** Services it started that run, and had not said that they are well when it ended. */
			notReady: z.array(z.string()),
			warnings: z.array(z.string()),
			/** Number of the first line returned, counted over the whole log. */
			from: z.number(),
			lines: z.array(z.string()),
			next: z.number()
		}),
		handle: ({ params, query }) => {
			const job = getJob(params.id) ?? notFound('job');
			const after = Math.max((query.after as number | undefined) ?? 0, job.dropped);
			const lines = job.lines.slice(after - job.dropped, after - job.dropped + JOB_MAX_LINES);
			return {
				id: job.id,
				kind: job.kind,
				status: job.status,
				startedAt: job.startedAt,
				finishedAt: job.finishedAt,
				error: job.error,
				notReady: job.notReady,
				warnings: job.warnings,
				from: after,
				lines,
				next: after + lines.length
			};
		}
	}
];
