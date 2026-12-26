// One entry point for the services/system pages: the root agent, or (only when
// ATC_E2E_FAKE_STATS=1, set by the Playwright web server) deterministic in-memory fakes.
import { fake } from '#lib/server/fake.js';
import { runningJob, startJob } from '#lib/server/platform/jobs.js';
import * as m from '#lib/paraglide/messages.js';
import { standsFor } from '#lib/server/agent/checked.js';
import { agent } from '#lib/server/agent/client.js';
import { followOp, type FollowEnd } from '#lib/server/agent/stream.js';
import { agentReady } from '#lib/server/host/monitor.js';
import { Cached } from '#lib/server/platform/cache.js';
import { publishUnit } from '#lib/server/platform/live.js';
import {
	FAKE_CHECKED_AT,
	fakeFollow,
	fakeGetService,
	fakeJournal,
	fakeKill,
	fakeListServices,
	fakePackages,
	fakeProcesses,
	fakeServiceAction,
	fakeUpgrade
} from '#lib/server/host/system-fake.js';
import { isActionAllowed, type ServiceAction } from '#lib/services.js';
import type { ProcessSort, SortOrder } from '#lib/processes.js';
import type { JournalEntry, OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { AgentError, UNLIMITED_MS } from '#lib/shared/agent/protocol.js';

/** Job kind of the (single) running package upgrade; stored in old job and audit records. */
export const APT_JOB = 'apt.upgrade';

/** Runs after an apt upgrade finished (ok or not): the alert rules re-read the update summary. */
export const updateHooks: { finished: (() => void | Promise<void>)[] } = { finished: [] };

export { agentReady };
export type ServiceRow = OpResult<'service.list'>['services'][number];
export type ServiceDetail = OpResult<'service.get'>;
export type ProcessRow = OpResult<'system.processes'>['processes'][number];
export type JournalFilter = {
	unit?: string;
	priority?: number;
	grep?: string;
	lines: number;
	boot: boolean;
};
export type Updates = OpResult<'packages.updates'>;
export type UpdatesSummary = { count: number; security: number; rebootRequired: boolean };

// ---- services ----------------------------------------------------------------------------------
/** `enabled: false` for who reads the state alone (the alert rule): one program less each time. */
export async function listServices({ enabled = true }: { enabled?: boolean } = {}): Promise<
	ServiceRow[]
> {
	if (fake()) return standsFor('service.list', { services: fakeListServices() }).services;
	return (
		await agent.call('service.list', enabled ? {} : { enabled: false }, { timeoutMs: 20_000 })
	).services;
}

export async function getService(name: string): Promise<ServiceDetail> {
	if (fake()) return standsFor('service.get', fakeGetService(name));
	return agent.call('service.get', { name });
}

export async function serviceAction(
	name: string,
	action: ServiceAction
): Promise<{ active: string; enabled: string; pending?: boolean }> {
	if (!isActionAllowed(name, action)) {
		throw new AgentError('forbidden', `${name} is protected: ${action} is not allowed`);
	}
	const r: { active: string; enabled: string; pending?: boolean } = fake()
		? standsFor('service.action', { ok: true, ...fakeServiceAction(name, action) })
		: // longer than the agent waits for systemd: past its wait the answer is "still going"
			await agent.call('service.action', { name, action }, { timeoutMs: 120_000 });
	// every open page showing the unit takes the new state; a later crash comes from the agent
	publishUnit({ name, active: r.active, sub: '', enabled: r.enabled });
	return { active: r.active, enabled: r.enabled, ...(r.pending ? { pending: true } : {}) };
}

// ---- processes ---------------------------------------------------------------------------------
export async function listProcesses(
	sort: ProcessSort,
	order: SortOrder,
	limit: number
): Promise<ProcessRow[]> {
	if (fake())
		return standsFor('system.processes', { processes: fakeProcesses(sort, order, limit) })
			.processes;
	return (await agent.call('system.processes', { sort, order, limit })).processes;
}

export async function killProcess(pid: number, signal: 'TERM' | 'KILL'): Promise<void> {
	if (fake()) return fakeKill(pid);
	await agent.call('process.kill', { pid, signal });
}

// ---- journal -----------------------------------------------------------------------------------
export async function queryJournal(
	f: JournalFilter
): Promise<{ entries: JournalEntry[]; cursor: string | null }> {
	if (fake()) return fakeJournal(f);
	const params: OpParams<'journal.query'> = {
		lines: f.lines,
		boot: f.boot,
		...(f.unit ? { unit: f.unit } : {}),
		...(f.priority !== undefined ? { priority: f.priority } : {}),
		...(f.grep ? { grep: f.grep } : {})
	};
	return agent.call('journal.query', params, { timeoutMs: 30_000 });
}

/** Streams new entries to `onEntry`; returns the stop function (closes the agent call). */
export function followJournal(
	f: { unit?: string; priority?: number; afterCursor?: string },
	onEntry: (e: JournalEntry) => void,
	onEnd?: (end: FollowEnd) => void
): () => void {
	if (fake()) return fakeFollow(f, onEntry);
	return followOp(
		'journal.follow',
		f,
		(event, data) => {
			if (event !== 'log') return;
			const e = (data ?? {}) as Partial<JournalEntry>;
			if (typeof e.message === 'string' && typeof e.cursor === 'string') onEntry(e as JournalEntry);
		},
		onEnd
	);
}

// ---- apt ---------------------------------------------------------------------------------------
const UPDATES_TTL_MS = 10 * 60_000;
// shared by the home tile and the services updates tab; both "Yenile" buttons bust it
const updatesCache = new Cached<Updates>(
	'packages.updates',
	['home', 'services'],
	UPDATES_TTL_MS,
	() => agent.call('packages.updates', { refresh: false }, { timeoutMs: 120_000 })
);

const fakeUpdates = (): Updates => ({
	packages: fakePackages(),
	checkedAt: FAKE_CHECKED_AT,
	rebootRequired: true
});

/** The cached list (10 min) or, with `refresh`, newly read package lists that replaces it. */
export async function listUpdates(refresh: boolean): Promise<Updates> {
	if (fake()) return standsFor('packages.updates', fakeUpdates());
	if (!refresh) return updatesCache.get();
	const value = await agent.call('packages.updates', { refresh: true }, { timeoutMs: 120_000 });
	updatesCache.set(value);
	return value;
}

export const summarize = (u: Updates): UpdatesSummary => ({
	count: u.packages.length,
	security: u.packages.filter((p) => p.security).length,
	rebootRequired: u.rebootRequired
});

/** Cached for 10 minutes, never refreshes the package index; null when unknown or the agent is down. */
export async function updatesSummary(): Promise<UpdatesSummary | null> {
	if (fake()) return summarize(fakeUpdates());
	if (!agentReady()) return null;
	try {
		return summarize(await updatesCache.get());
	} catch {
		return null;
	}
}

export function invalidateUpdatesCache(): void {
	updatesCache.invalidate();
}

/** How long a call that was lost waits for the agent to be back, and how often it may be lost. */
const AGENT_BACK_MS = 120_000;
const MAX_LOST_CALLS = 20;
/** The call ended because the connection did, not because the agent said anything about the work. */
const lostCall = (err: unknown): boolean =>
	err instanceof AgentError && err.code === 'internal' && /connection closed/.test(err.message);

type UpgradeDeps = {
	call?: typeof agent.call;
	/** Test hook: the wait between two looks for the agent. */
	pauseMs?: number;
};

/**
 * Upgrades everything, or only the named `packages`; with `resume` starts nothing and reads on the
 * upgrade that is running. The upgrade is a run of its own on the server (agent: detached.ts): when
 * the agent is replaced under it (an update of the panel does that) the call is lost, not the
 * upgrade, and the lines are read on from where they stopped. It has no time limit here either: the
 * hour it had ended apt in the middle of dpkg on a slow server (audit 2026-12-23).
 */
export async function runUpgrade(
	emit: (line: string) => void,
	packages?: string[],
	resume = false,
	deps: UpgradeDeps = {}
): Promise<{ ok: true; upgraded: number; rebootRequired: boolean }> {
	const pauseMs = deps.pauseMs ?? 2000;
	try {
		if (fake()) return await fakeUpgrade(emit);
		const call = deps.call ?? agent.call.bind(agent);
		let lines = 0;
		let attach = resume;
		for (let lost = 0; ; lost++) {
			try {
				return await call(
					'packages.upgrade',
					attach ? { attach: { after: lines } } : packages?.length ? { packages } : {},
					{
						timeoutMs: UNLIMITED_MS,
						onEvent: (event, data) => {
							if (event !== 'log') return;
							const line = (data as { line?: unknown } | null)?.line;
							if (typeof line !== 'string') return;
							lines++;
							emit(line);
						}
					}
				);
			} catch (err) {
				// nothing to read on: it ended while nobody could be told
				if (attach && err instanceof AgentError && err.code === 'not_found')
					throw new Error(m.updates_upgrade_end_unseen(), { cause: err });
				if (!lostCall(err) || lost >= MAX_LOST_CALLS) throw err;
				attach = true;
				for (let waited = 0; waited < AGENT_BACK_MS; waited += pauseMs) {
					await new Promise((r) => setTimeout(r, pauseMs));
					if (await call('agent.ping', {}, { timeoutMs: 3000 }).then(Boolean, () => false)) break;
				}
			}
		}
	} finally {
		invalidateUpdatesCache();
		for (const fn of updateHooks.finished)
			void Promise.resolve()
				.then(fn)
				.catch(() => undefined);
	}
}

/** Whether a package upgrade runs on the server, started by this panel or not. */
export async function upgradeRunning(): Promise<boolean> {
	if (fake()) return runningJob(APT_JOB) !== undefined;
	// an agent that does not know the question, or does not answer: nothing known to run
	return agent.call('packages.upgrading', {}, { timeoutMs: 10_000 }).then(
		(r) => r.running,
		() => false
	);
}

/**
 * An upgrade that runs with no job of this panel reading it (the panel was restarted under it): a
 * job takes it over, so that its lines are shown again and nothing else starts apt beside it.
 * Returns whether one was taken over.
 */
export async function resumeUpgrade(): Promise<boolean> {
	if (fake() || runningJob(APT_JOB) || !(await upgradeRunning())) return false;
	if (runningJob(APT_JOB)) return false;
	startJob(APT_JOB, (emit) => runUpgrade(emit, undefined, true), { exclusive: true });
	return true;
}

export async function reboot(): Promise<void> {
	if (fake()) return;
	try {
		await agent.call('system.reboot', {}, { timeoutMs: 10_000 });
	} catch (err) {
		// the agent may die with the machine before it answers; only a refusal is an error
		if (err instanceof AgentError && err.code === 'forbidden') throw err;
	}
}
