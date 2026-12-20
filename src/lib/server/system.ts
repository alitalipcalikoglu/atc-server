// One entry point for the services/system pages: the root agent, or (only when
// ATC_E2E_FAKE_STATS=1, set by the Playwright web server) deterministic in-memory fakes.
import { agent } from '#lib/server/agent/client.js';
import { streamOp } from '#lib/server/agent/stream.js';
import { agentReady } from '#lib/server/monitor.js';
import { Cached } from '#lib/server/cache.js';
import { publishUnit } from '#lib/server/live.js';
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
} from '#lib/server/system-fake.js';
import { isActionAllowed, type ServiceAction } from '#lib/services.js';
import type { ProcessSort, SortOrder } from '#lib/processes.js';
import type { JournalEntry, OpParams, OpResult } from '#lib/shared/agent/ops.js';
import { AgentError } from '#lib/shared/agent/protocol.js';

/** Job kind of the (single) running package upgrade; stored in old job and audit records. */
export const APT_JOB = 'apt.upgrade';

/** Runs after an apt upgrade finished (ok or not): the alert rules re-read the update summary. */
export const updateHooks: { finished: (() => void | Promise<void>)[] } = { finished: [] };

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';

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
export async function listServices(): Promise<ServiceRow[]> {
	if (fake()) return fakeListServices();
	return (await agent.call('service.list', {}, { timeoutMs: 20_000 })).services;
}

export async function getService(name: string): Promise<ServiceDetail> {
	if (fake()) return fakeGetService(name);
	return agent.call('service.get', { name });
}

export async function serviceAction(
	name: string,
	action: ServiceAction
): Promise<{ active: string; enabled: string }> {
	if (!isActionAllowed(name, action)) {
		throw new AgentError('forbidden', `${name} is protected: ${action} is not allowed`);
	}
	const r = fake()
		? fakeServiceAction(name, action)
		: await agent.call('service.action', { name, action }, { timeoutMs: 60_000 });
	// every open page showing the unit takes the new state; a later crash comes from the agent
	publishUnit({ name, active: r.active, sub: '', enabled: r.enabled });
	return { active: r.active, enabled: r.enabled };
}

// ---- processes ---------------------------------------------------------------------------------
export async function listProcesses(
	sort: ProcessSort,
	order: SortOrder,
	limit: number
): Promise<ProcessRow[]> {
	if (fake()) return fakeProcesses(sort, order, limit);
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
	onEntry: (e: JournalEntry) => void
): () => void {
	if (fake()) return fakeFollow(f, onEntry);
	const stream = streamOp('journal.follow', f, (event, data) => {
		if (event !== 'log') return;
		const e = (data ?? {}) as Partial<JournalEntry>;
		if (typeof e.message === 'string' && typeof e.cursor === 'string') onEntry(e as JournalEntry);
	});
	return stream.close;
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
	if (fake()) return fakeUpdates();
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

/** Upgrades everything, or only the named `packages`. */
export async function runUpgrade(
	emit: (line: string) => void,
	packages?: string[]
): Promise<{ ok: true; upgraded: number; rebootRequired: boolean }> {
	try {
		if (fake()) return await fakeUpgrade(emit);
		return await agent.call('packages.upgrade', packages?.length ? { packages } : {}, {
			timeoutMs: 60 * 60_000,
			onEvent: (event, data) => {
				if (event !== 'log') return;
				const line = (data as { line?: unknown } | null)?.line;
				if (typeof line === 'string') emit(line);
			}
		});
	} finally {
		invalidateUpdatesCache();
		for (const fn of updateHooks.finished)
			void Promise.resolve()
				.then(fn)
				.catch(() => undefined);
	}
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
