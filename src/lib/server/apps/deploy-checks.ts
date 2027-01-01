// Whether a release works once it is started: its processes stay up, its address answers.
import * as m from '#lib/paraglide/messages.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { ownsProcess } from '#lib/server/apps/app-names.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { HEALTH_STATUSES_DEFAULT, parseStatusList, statusAccepted } from '#lib/apps.js';
import { type AppRow } from '#lib/server/apps/apps.js';
import { ownProcessNames } from '#lib/server/apps/app-account.js';
import { app } from '#lib/server/db/schema.js';
import { because, retried } from '#lib/server/platform/retry.js';
import { standbyName } from '#lib/server/apps/standby.js';
import { eq } from 'drizzle-orm';
import type { DeployDeps } from '#lib/server/apps/deploy-context.js';

/**
 * Polls the app (its port on loopback, or the address `at` names each time) until an answer with one of the accepted codes arrives or the timeout
 * passes. A 404 or 403 is no proof the app works: only the codes the app's setting names count.
 */
export async function healthCheck(
	at: number | (() => Promise<string | null>),
	path: string,
	timeoutMs: number,
	f: typeof fetch,
	signal?: AbortSignal,
	accept: readonly [number, number][] = parseStatusList(HEALTH_STATUSES_DEFAULT) ?? []
): Promise<{ ok: boolean; status: number | null; ms: number }> {
	const started = performance.now();
	let status: number | null = null;
	while (performance.now() - started < timeoutMs && !signal?.aborted) {
		try {
			const host = typeof at === 'number' ? `127.0.0.1:${at}` : await at();
			if (host === null) throw new Error('no address yet');
			const r = await f(`http://${host}${path}`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(5000)
			});
			status = r.status;
			await r.body?.cancel().catch(() => undefined);
			if (statusAccepted(r.status, accept))
				return { ok: true, status, ms: Math.round(performance.now() - started) };
		} catch {
			status = null;
		}
		// most apps answer within the first seconds: nobody waits a whole one for them
		await sleep(performance.now() - started < 5000 ? 200 : 1000);
	}
	return { ok: false, status, ms: Math.round(performance.now() - started) };
}

/**
 * What answers on the port is the app: another program that took it first would pass the health
 * check in its place. By its processes, not by its account: another program may run under the same.
 * A port nobody could tell the owner of is not the app's.
 */
export async function ownsPort(row: AppRow, a: AgentLike, port: number): Promise<void> {
	const beside = standbyName(row.id);
	const names =
		port === row.port
			? (await ownProcessNames(row.id, a)).filter((name) => name !== beside)
			: [beside];
	const r = await a.call('net.listener', { port, names }, { timeoutMs: 15_000 });
	if (r.strangers.length)
		throw new Error(
			`port ${port} is answered by a program that is not the app (account ${r.strangers.join(', ')})`
		);
	if (r.listening === 0) throw new Error(`no program listens on port ${port} any more`);
}

/** Whether the app itself, and no other program, answers on its own port now; healthy if it says so. */
export const answersOnce = async (row: AppRow, f: typeof fetch, a: AgentLike): Promise<boolean> =>
	(row.healthPath === null ||
		(await healthCheck(row.port, row.healthPath, 1000, f, undefined, acceptedBy(row))).ok) &&
	ownsPort(row, a, row.port).then(
		() => true,
		() => false
	);

const acceptedBy = (row: AppRow) =>
	parseStatusList(row.healthStatuses) ?? parseStatusList(HEALTH_STATUSES_DEFAULT) ?? [];

/** The checks of one deploy, the same for its release and for the one it goes back to. */
export function releaseChecks(row: AppRow, d: DeployDeps, emit: (line: string) => void) {
	/** The end of the error log of every process named: what the start said about itself. */
	const showErrors = async (names: readonly string[]): Promise<void> => {
		for (const name of names) {
			const tail = await d.agent
				.call('pm2.logs', { name, lines: 30, sinceStart: true }, { timeoutMs: 15_000 })
				.then((r) => r.err)
				.catch(() => [] as string[]);
			for (const line of tail) emit(`[${name}] ${line}`);
		}
	};
	/** Not known counts as running: an app is rather started than left down. */
	const isRunning = (): Promise<boolean> =>
		d.agent
			.call('pm2.list', {}, { timeoutMs: 15_000 })
			.then((r) =>
				r.processes.some(
					(p) =>
						ownsProcess(row.id, p.name) &&
						['online', 'launching', 'waiting restart'].includes(p.status)
				)
			)
			.catch(() => true);
	/** A process that died or restarted within the settle window fails the deploy with its error log. */
	const verifyStarted = async (names: string[]): Promise<void> => {
		await sleep(d.settleMs ?? 3000);
		for (const name of names) {
			// no answer and no process are both failures: a deploy is not called good on no evidence
			const procs = await retried(() =>
				d.agent.call('pm2.describe', { name }, { timeoutMs: 15_000 })
			).then(
				(r) => r.processes ?? [],
				(err: unknown) => {
					throw new Error(because(`the state of process ${name} could not be read`, err));
				}
			);
			if (procs.length === 0) {
				await showErrors([name]);
				throw new Error(m.deploy_error_no_process({ name }));
			}
			const bad = procs.find((p) =>
				p.scheduled
					? p.status === 'errored'
					: (p.status !== 'online' && p.status !== 'launching') || p.restarts > 0
			);
			if (!bad) continue;
			await showErrors([name]);
			throw new Error(
				bad.restarts > 0
					? m.deploy_error_restarts({ name, count: bad.restarts })
					: m.deploy_error_not_online({ name, status: bad.status })
			);
		}
	};

	const accept = acceptedBy(row);
	/** The app's health check, the same for a deploy and for the release it goes back to. */
	const checkHealth = async (
		names: readonly string[],
		signal?: AbortSignal,
		port = row.port
	): Promise<void> => {
		if (!row.healthPath) return;
		emit(
			`-- health check ${row.healthPath}, healthy: ${row.healthStatuses} (max ${Math.round(row.healthTimeoutMs / 1000)} s)`
		);
		const h = await healthCheck(port, row.healthPath, row.healthTimeoutMs, d.fetch, signal, accept);
		if (h.status !== null)
			d.db.update(app).set({ healthCode: h.status }).where(eq(app.id, row.id)).run();
		if (!h.ok) await showErrors(names);
		if (!h.ok)
			throw new Error(
				`health check failed (status ${h.status ?? 'none'} after ${Math.round(h.ms / 1000)} s; healthy: ${row.healthStatuses})`
			);
		emit(`-- healthy (${h.status}) after ${Math.round(h.ms / 1000)} s`);
	};

	const verifyListener = (port: number): Promise<void> => ownsPort(row, d.agent, port);

	return { isRunning, verifyStarted, verifyListener, checkHealth };
}
