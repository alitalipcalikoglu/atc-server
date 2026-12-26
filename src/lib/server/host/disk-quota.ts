// Disk limits of apps: the kernel's user quota on the file system that holds /srv/apps, one
// hard limit per app user. Under ATC_E2E_FAKE_STATS=1 disk-quota-fake.ts stands in for the agent.
import { agentOr } from '#lib/server/agent/checked.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { startJob, type Job } from '#lib/server/platform/jobs.js';
import type { OpResult } from '#lib/shared/agent/ops.js';

export type QuotaStatus = OpResult<'quota.status'>;
export type QuotaUsage = OpResult<'quota.usage'>['users'][string];
export const QUOTA_ENABLE_JOB = 'quota.enable';

type Deps = { agent?: AgentLike };
const standIn = () => import('./disk-quota-fake.js').then((f) => f.fakeAgent);
const agentOf = (d: Deps) => agentOr(standIn, d.agent);

export const quotaStatus = (d: Deps = {}) =>
	agentOf(d).call('quota.status', {}, { timeoutMs: 30_000 });
export const setDiskLimit = (user: string, limitMb: number | null, d: Deps = {}) =>
	agentOf(d).call('quota.set', { user, limitMb }, { timeoutMs: 60_000 });
/** `settled: false` for a look that repeats (the alert rule): the disk is not flushed first. */
export const quotaUsage = async (d: Deps = {}, { settled = true }: { settled?: boolean } = {}) =>
	(await agentOf(d).call('quota.usage', settled ? {} : { settled: false }, { timeoutMs: 90_000 }))
		.users;

/** Switches user quota on as a job: package, fstab, remount and the first count (minutes). */
export function enableQuota(d: Deps = {}): Job {
	const a = agentOf(d);
	return startJob(
		QUOTA_ENABLE_JOB,
		async (emit) => {
			await a.call(
				'quota.enable',
				{},
				{
					timeoutMs: 6 * 3600_000,
					onEvent: (_e, data) => emit(String((data as { line?: string }).line ?? ''))
				}
			);
			return { ok: true };
		},
		{ exclusive: true }
	);
}

/** What an app user takes against its limit; null when quota cannot say (off, agent down). */
export async function userDiskUse(
	user: string,
	d: Deps = {}
): Promise<{ usedBytes: number; limitBytes: number } | null> {
	const u = (await quotaUsage(d).catch(() => null))?.[user];
	return u ? { usedBytes: u.usedKb * 1024, limitBytes: u.limitKb * 1024 } : null;
}
