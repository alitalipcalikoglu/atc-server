// After a start of a stack: do its services run? `docker compose up -d` does not say.
import { setTimeout as sleep } from 'node:timers/promises';
import { errMessage } from '#lib/shared/error-message.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { noteNotReady } from '#lib/server/platform/jobs.js';
import { asksForNone, type StackPlan, stackPlan } from '#lib/server/docker/stack-plan.js';
import * as m from '#lib/paraglide/messages.js';

/**
 * How long the services must stay up after a start, how long one that ends and is started again may
 * take to get there, and how long a health check may take to settle.
 */
export const stackWatch = {
	ms: 10_000,
	againMs: 45_000,
	healthMs: 120_000,
	/** How long the state of the services may stay unreadable. */
	blindMs: 60_000,
	everyMs: 1000
};

type ServiceState = NonNullable<
	Awaited<ReturnType<typeof agent.call<'docker.compose'>>>['services']
>[number];
/**
 * Why a container of a stack did not come up; null: it runs, is started again, or has done its work.
 * `lasts`: the service never ends by itself, so one that ended without an error is gone as well.
 */
export function serviceFailure(now: ServiceState, lasts = false): string | null {
	const { service } = now;
	if (lasts && now.state === 'exited' && now.exitCode === 0)
		return m.stacks_error_service_ended({ service });
	if ((now.state === 'exited' || now.state === 'dead') && now.exitCode !== 0)
		return m.stacks_error_service_exit({ service, code: now.exitCode });
	if (now.health === 'unhealthy') return m.stacks_error_service_unhealthy({ service });
	return null;
}

/** Of a service that ended without an error the file may not say whether it was to stay: the reader can. */
function noteEnded(
	services: readonly ServiceState[],
	plan: StackPlan | undefined,
	emit: (line: string) => void
): void {
	const ended = services.filter((s) => s.state === 'exited' && s.exitCode === 0);
	for (const service of new Set(ended.map((s) => s.service)))
		if (!plan?.ends.has(service)) emit(`-- ${m.stacks_note_ended({ service })}`);
}

/** States of a container that is there and does nothing. */
const IDLE = new Set(['created', 'paused']);

/** What the file asks for; `why`: it could not be read; neither: the answer says nothing. */
export async function planOf(
	stack: { project: string; dir: string; file: string },
	via: AgentLike
): Promise<{ plan?: StackPlan; why?: string }> {
	let output: string;
	try {
		const config = { ...stack, verb: 'config' as const, removeVolumes: false };
		({ output } = await via.call('docker.compose', config, { timeoutMs: 60_000 }));
	} catch (e) {
		return { why: errMessage(e) };
	}
	// (an answer without a word: only from a test's stand-in)
	if (!output) return {};
	try {
		return { plan: stackPlan(output) };
	} catch (e) {
		// cut or broken is not "asks for nothing": a missing service went unnoticed
		return { why: errMessage(e) };
	}
}

/**
 * `up -d` ends when the containers are started, not when their programs run: a new version that
 * ends a moment later left the job "done", the update recorded and the way back unused.
 * The services are watched for a while: one that ends with an error, is found unhealthy or does not
 * stay up fails the job. One that ends with success has done its work. Ending a few times is no
 * failure yet: some programs do after each step of changing their data for a new version, or while
 * their database is not up, and run from then on. A health check that has not settled in time is no
 * failure either: the job ends, and says which services are not ready. A file that cannot be read is
 * asked for again: judged by the containers that are there, a service that never began was not missed.
 * Answers how many containers each service has; null when the file did not say.
 */
export async function watchServices(
	stack: { project: string; dir: string; file: string },
	emit: (line: string) => void,
	via: AgentLike
): Promise<Map<string, number> | null> {
	let read = await planOf(stack, via);
	const restarts = new Map<string, number>();
	const began = Date.now();
	/** Since when every service is up without a new start, and when one was first started again. */
	let steady = began;
	let again: number | null = null;
	let blind: { since: number; why: string } | null = null;
	for (;;) {
		const services = await via
			.call('docker.compose', { ...stack, verb: 'ps', removeVolumes: false }, { timeoutMs: 60_000 })
			.then(
				(r) => r.services,
				(e: unknown) => ({ error: errMessage(e) })
			);
		const now = Date.now();
		// (an answer without a list: only from a test's stand-in)
		if (!services) return null;
		if (!Array.isArray(services)) {
			const why = services.error;
			if (!blind) emit(`-- the state of the services could not be read, asked again: ${why}`);
			blind ??= { since: now, why };
			// not known is not "they run": a new version that had ended was recorded as installed
			if (now - blind.since >= stackWatch.blindMs) throw new Error(m.stacks_error_unread({ why }));
			await sleep(stackWatch.everyMs);
			continue;
		}
		blind = null;
		// `up` said that it started them: a list without any is not "they run", but for a file that asks
		// for none (each service at zero copies, or run by a program of its own)
		if (services.length === 0) {
			const none = asksForNone(read.plan);
			if (none) return none;
			if (now - began >= stackWatch.againMs) throw new Error(m.stacks_error_no_container());
			await sleep(stackWatch.everyMs);
			continue;
		}
		// a container that was never started or stands still is no more there than one that is missing
		const { plan } = read;
		const absent = [...(plan?.copies ?? new Map(services.map((s) => [s.service, 1])))]
			.filter(
				([service, copies]) =>
					services.filter((s) => s.service === service && !IDLE.has(s.state)).length < copies
			)
			.map(([service]) => service);
		if (absent.length > 0) {
			steady = now;
			if (now - began >= stackWatch.againMs)
				throw new Error(m.stacks_error_service_absent({ services: absent.join(', ') }));
		}
		for (const s of services) {
			const restarted =
				s.state === 'restarting' || s.restarts > (restarts.get(s.name) ?? s.restarts);
			restarts.set(s.name, s.restarts);
			if (restarted) {
				if (again === null)
					emit(`-- ${s.service}: it ended and is started again; watched until it stays up`);
				again ??= now;
				steady = now;
			}
			const why =
				serviceFailure(s, plan?.lasting.has(s.service)) ??
				(restarted && again !== null && now - again >= stackWatch.againMs
					? m.stacks_error_service_restarts({ service: s.service })
					: null);
			if (!why) continue;
			const { lines } = await via
				.call('docker.logs', { id: s.name, tail: 20 }, { timeoutMs: 20_000 })
				.catch(() => ({ lines: [] }));
			for (const l of lines) emit(l.line);
			throw new Error(why);
		}
		if (read.why !== undefined && now - steady >= stackWatch.ms) {
			if (now - began >= stackWatch.blindMs)
				throw new Error(m.stacks_error_unread({ why: read.why }));
			await sleep(stackWatch.everyMs);
			read = await planOf(stack, via);
			continue;
		}
		const settling = services.filter((s) => s.state === 'running' && s.health === 'starting');
		if (
			now - steady >= stackWatch.ms &&
			(settling.length === 0 || now - began >= stackWatch.healthMs)
		) {
			for (const s of settling)
				emit(`-- ${s.service}: its health check has not said yet whether it is well`);
			noteNotReady(settling.map((s) => s.service));
			noteEnded(services, plan, emit);
			return plan?.copies ?? null;
		}
		await sleep(stackWatch.everyMs);
	}
}
