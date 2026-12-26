// The REST API, v1: one table of endpoints. Writes run the very form actions the pages post to
// (same checks, same jobs, same audit lines, with "API: <key name>" as the actor); reads return the
// fields documented by the zod schemas below, from which /api/v1/openapi.json is made.
import { errMessage } from '#lib/server/platform/error-text.js';
import { log } from '#lib/server/log.js';
import {
	FAILURE_STATUS,
	failureHeaders,
	type FailureReason
} from '#lib/server/platform/failure.js';
import { API_PAGE_DEFAULT, API_PAGE_MAX, Paged } from '#lib/server/api/http.js';
import { hostname } from 'node:os';
import { isActionFailure, isHttpError, isRedirect, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import pkg from '../../../../../package.json' with { type: 'json' };
import { type ApiScope } from '#lib/api.js';
import { deployAction } from '#lib/server/apps/release-actions.js';
import { processAction } from '#lib/server/apps/app-actions.js';
import { appProcesses } from '#lib/server/apps/app-runtime.js';
import { appsPage, getApp, type listApps } from '#lib/server/apps/apps.js';
import { runAction } from '#lib/server/backup/backup-actions.js';
import { describeRepo, listRepos } from '#lib/server/backup/backup-repos.js';
import { listRuns } from '#lib/server/backup/backups.js';
import { containerActionAction } from '#lib/server/docker/docker-actions.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { getJob, JOB_MAX_LINES } from '#lib/server/platform/jobs.js';
import { latestStats } from '#lib/server/host/monitor.js';
import { getSite, sitesPage } from '#lib/server/sites/sites.js';
import { parseDomains, type listSites } from '#lib/server/sites/site-rows.js';
import { deploySiteAction } from '#lib/server/sites/site-actions.js';

type Action = (event: RequestEvent) => unknown;

export type Endpoint = {
	method: 'GET' | 'POST';
	/** `{name}` marks a path parameter. */
	path: string;
	/** Every endpoint needs one: an endpoint without a scope was open to any key (audit 2026-12-23). */
	scope: ApiScope;
	summary: string;
	params?: z.ZodObject;
	query?: z.ZodObject;
	body?: z.ZodObject;
	response: z.ZodType;
	/** A list: answers one page of it (`pageQuery`), the total and the next page in headers. */
	paged?: true;
	handle: (ctx: {
		event: RequestEvent;
		params: Record<string, string>;
		query: Record<string, unknown>;
		body: Record<string, unknown>;
	}) => unknown;
};

/** An endpoint's answer other than 200: what the action said, with its status. */
export class ApiFailure extends Error {
	constructor(
		readonly status: number,
		readonly error: string,
		readonly fieldErrors?: Record<string, string>,
		/** Sent with the answer: `Retry-After` of a busy server. */
		readonly headers: Record<string, string> = {},
		/** Said in the answer beside the status: `conflict`, `busy`, `unreachable`, `timeout`. */
		readonly reason?: FailureReason
	) {
		super(error);
	}
}

/** The failure of an action or a call as the API says it: the status of its reason, else 400. */
export const failureOf = (
	text: string,
	reason: FailureReason | null | undefined,
	fieldErrors?: Record<string, string>
): ApiFailure =>
	new ApiFailure(
		reason ? FAILURE_STATUS[reason] : 400,
		text,
		fieldErrors,
		failureHeaders(reason ?? null),
		reason ?? undefined
	);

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

/** Runs a page's form action with these fields, as if the page had posted them. */
async function runFormAction(
	event: RequestEvent,
	action: Action,
	page: string,
	params: Record<string, string>,
	fields: Record<string, string>
): Promise<Record<string, unknown>> {
	const url = new URL(`${page}?/api`, event.url.origin);
	const request = new Request(url, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(fields)
	});
	let out: unknown;
	try {
		out = await action({ ...event, request, url, params });
	} catch (err) {
		if (isHttpError(err)) throw new ApiFailure(err.status, err.body.message);
		if (isRedirect(err)) throw new ApiFailure(403, 'forbidden');
		throw err;
	}
	if (isActionFailure(out)) {
		const data = (out.data ?? {}) as { error?: string; message?: string };
		throw new ApiFailure(out.status, data.error ?? data.message ?? 'failed');
	}
	const o = (out ?? {}) as {
		ok?: boolean;
		error?: string;
		fieldErrors?: Record<string, string>;
		reason?: FailureReason;
	};
	if (o.ok === false) throw failureOf(o.error ?? 'failed', o.reason, o.fieldErrors);
	const rest: Record<string, unknown> = { ...o };
	delete rest.kind;
	delete rest.ok;
	return { ok: true, ...rest };
}

const actionResult = z
	.object({ ok: z.literal(true), jobId: z.string().optional() })
	.catchall(z.unknown());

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
	// "the app is down" (audit 2026-12-23)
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

export const ENDPOINTS: Endpoint[] = [
	{
		method: 'GET',
		path: '/server',
		scope: 'server:read',
		summary: 'The server: version, host name and the latest usage figures',
		response: z.object({
			version: z.string(),
			hostname: z.string(),
			at: nullable(z.string()),
			cpuPct: nullable(z.number()),
			memory: nullable(z.object({ totalBytes: z.number(), usedBytes: z.number() })),
			load: nullable(z.tuple([z.number(), z.number(), z.number()]))
		}),
		handle: () => {
			const s = latestStats();
			return {
				version: pkg.version,
				hostname: hostname(),
				at: s?.at ?? null,
				cpuPct: s?.cpu.usagePct ?? null,
				memory: s ? { totalBytes: s.memory.totalBytes, usedBytes: s.memory.usedBytes } : null,
				load: s?.loadavg ?? null
			};
		}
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
			(await listContainers(true)).map((c) => ({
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
			// rest: the caller believed all of them were written (audit 2026-12-23)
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
				from: after,
				lines,
				next: after + lines.length
			};
		}
	}
];
