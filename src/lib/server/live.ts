// What changed, for the open pages: one hub the panel's own changes (every audited action, every
// job that ends) and the server's own (a unit that crashes after a start, a container that dies)
// are published to, and that `/api/live` passes on. The agent's event stream runs only while at
// least one browser listens and stops a little after the last one leaves; nothing is polled.
import { fake } from '#lib/server/fake.js';
import { requestOrigin } from '#lib/server/page-read.js';
import { z } from 'zod';
import { streamOp, type AgentStream } from '#lib/server/agent/stream.js';
import { jobHooks } from '#lib/server/jobs.js';
import { log } from '#lib/server/log.js';
import { auditArea, type AuditArea } from '#lib/audit.js';
import type { RefreshScope } from '#lib/refresh.js';

export type UnitState = { name: string; active: string; sub: string; enabled: string };
export type ContainerEvent = { id: string; name: string; action: string; project: string | null };
export type Pm2Event = { app: string; event: string };
export type LiveEvent =
	| ({ type: 'unit' } & UnitState)
	| ({ type: 'container' } & ContainerEvent)
	| ({ type: 'pm2' } & Pm2Event)
	/** A VPN device connected or dropped. */
	| { type: 'vpn' }
	/** Data of these refresh scopes changed: pages that show it load it again. */
	/** `self`: every change in it came from the listening page's own session. */
	/** `jobs`: the jobs whose end it tells of, when nothing else is in it. */
	| { type: 'scopes'; scopes: RefreshScope[]; self: boolean; jobs?: string[] };

const unitEvent = z.object({
	type: z.literal('unit'),
	name: z.string().max(256),
	active: z.string().max(32),
	sub: z.string().max(64),
	enabled: z.string().max(32)
});
const containerEvent = z.object({
	type: z.literal('container'),
	id: z.string().max(128),
	name: z.string().max(256),
	action: z.string().max(128),
	project: z.string().max(256).nullable()
});
const pm2Event = z.object({
	type: z.literal('pm2'),
	app: z.string().max(256),
	event: z.string().max(64)
});
const vpnEvent = z.object({ type: z.literal('vpn') });
const agentEvent = z.union([unitEvent, containerEvent, pm2Event, vpnEvent]);

type Listener = (e: LiveEvent) => void;
/** Each listener with the session of its page (none: a listener outside a request). */
const listeners = new Map<Listener, string | undefined>();
/** The agent stream keeps running this long after the last page left (a reload, a tab switch). */
const LINGER_MS = 30_000;
const RETRY_START_MS = 1000;
const RETRY_MAX_MS = 30_000;
/** Scopes published together within this window go out as one event. */
const COALESCE_MS = 150;

let stream: AgentStream<'events.follow'> | null = null;
let lingerTimer: ReturnType<typeof setTimeout> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryMs = RETRY_START_MS;

function emit(e: LiveEvent): void {
	for (const l of listeners.keys()) {
		try {
			l(e);
		} catch (err) {
			log.warn({ err }, 'live listener failed');
		}
	}
}

function startStream(): void {
	if (stream || fake() || listeners.size === 0) return;
	const s = streamOp('events.follow', {}, (event, data) => {
		if (event !== 'log') return;
		const parsed = agentEvent.safeParse(data);
		if (!parsed.success) return;
		retryMs = RETRY_START_MS;
		emit(parsed.data);
	});
	stream = s;
	void s.done
		.catch(() => undefined)
		.then(() => {
			if (stream !== s) return;
			stream = null;
			// an agent restart or update ends the stream: follow again while pages listen
			if (listeners.size === 0) return;
			clearTimeout(retryTimer);
			retryTimer = setTimeout(startStream, retryMs);
			retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
		});
}

function stopStream(): void {
	clearTimeout(retryTimer);
	const s = stream;
	stream = null;
	s?.close();
}

/** Listens until the returned function is called. */
export function subscribeLive(listener: Listener, session?: string): () => void {
	listeners.set(listener, session);
	clearTimeout(lingerTimer);
	startStream();
	return () => {
		if (!listeners.delete(listener) || listeners.size > 0) return;
		clearTimeout(lingerTimer);
		lingerTimer = setTimeout(stopStream, LINGER_MS);
		lingerTimer.unref?.();
	};
}

/** Pages listening now (tests, the resource view). */
export const liveListeners = (): number => listeners.size;

/** A unit's state the panel itself just read (after an action): the same as the agent's. */
export function publishUnit(state: UnitState): void {
	if (listeners.size > 0) emit({ type: 'unit', ...state });
}

/** A container change the panel made or simulates (E2E). */
export function publishContainer(change: ContainerEvent): void {
	if (listeners.size > 0) emit({ type: 'container', ...change });
}

let pending = new Set<RefreshScope>();
/**
 * The sessions behind the pending scopes; '' for a change no request made (a timer) and
 * `job:<id>` for a job that ended.
 */
const JOB_ORIGIN = 'job:';
let origins = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Data of `scopes` changed; nearby calls are sent together. Each page is told whether all of it came
 * from its own session: a page that has just reloaded after its own action skips that echo, and
 * reloads for anyone else's.
 */
export function publishScopes(
	scopes: readonly RefreshScope[],
	origin: string | undefined = requestOrigin()
): void {
	if (listeners.size === 0 || scopes.length === 0) return;
	for (const s of scopes) pending.add(s);
	origins.add(origin ?? '');
	if (flushTimer) return;
	flushTimer = setTimeout(() => {
		flushTimer = undefined;
		const out = [...pending];
		const from = origins;
		pending = new Set();
		origins = new Set();
		// The page that watched a job loads everything again when the job ends: told which jobs
		// this is about, it does not load the same data a second time for this event.
		const jobs = [...from].every((o) => o.startsWith(JOB_ORIGIN))
			? [...from].map((o) => o.slice(JOB_ORIGIN.length))
			: undefined;
		for (const [l, session] of listeners) {
			const self = session !== undefined && from.size === 1 && from.has(session);
			try {
				l({ type: 'scopes', scopes: out, self, ...(jobs ? { jobs } : {}) });
			} catch (err) {
				log.warn({ err }, 'live listener failed');
			}
		}
	}, COALESCE_MS);
}

/** The refresh scopes behind each audit area (`auditArea()`: one vocabulary for both). */
const AREA_SCOPES: Record<AuditArea, RefreshScope[]> = {
	account: [],
	server: ['server', 'home'],
	terminal: ['terminal'],
	services: ['services', 'service', 'home'],
	files: ['files'],
	sites: ['sites', 'site', 'uptime', 'home'],
	uptime: ['uptime', 'home'],
	apps: ['apps', 'app', 'uptime', 'home'],
	store: ['store', 'docker', 'container', 'home'],
	docker: ['docker', 'container', 'store', 'databases', 'database', 'home'],
	databases: ['databases', 'database', 'home'],
	security: ['security', 'home'],
	backups: ['backups', 'home'],
	notifications: ['notifications', 'home'],
	settings: ['settings', 'home'],
	other: []
};

/** The scopes an audited action (`site.create`, `docker.container.stop`…) changes. */
export const scopesOfAction = (action: string): RefreshScope[] => AREA_SCOPES[auditArea(action)];

/** Job names whose first word is not an audit area. */
const JOB_AREAS: Record<string, string> = {
	backup: 'backups',
	restic: 'backups',
	caddy: 'sites',
	fail2ban: 'security',
	rclone: 'server',
	quota: 'apps',
	runtime: 'apps'
};

/** The scopes a finished job (`backup.run`, `docker.stack:shop`…) changed. */
export function scopesOfJob(name: string): RefreshScope[] {
	const head = name.split(/[.:]/)[0] ?? '';
	return scopesOfAction(JOB_AREAS[head] ?? head);
}

// a job that ends changes what it worked on: pages that show it follow
jobHooks.finished.push((job) => publishScopes(scopesOfJob(job.kind), `job:${job.id}`));

/** Test hook. */
export function resetLive(): void {
	listeners.clear();
	stopStream();
	clearTimeout(lingerTimer);
	clearTimeout(flushTimer);
	flushTimer = undefined;
	pending = new Set();
	origins = new Set();
	retryMs = RETRY_START_MS;
}
