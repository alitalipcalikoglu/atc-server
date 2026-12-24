// Disk limits of apps: the kernel's user quota on the file system that holds /srv/apps, one
// hard limit per app user. Under ATC_E2E_FAKE_STATS=1 an in-process fake stands in for the agent
// (quota off until switched on; every app user uses 120 MB, one whose id has "full" in it 95 %).
import { fake } from '#lib/server/fake.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { startJob, type Job } from '#lib/server/jobs.js';
import type { OpParams, OpResult } from '#lib/shared/agent/ops.js';

export type QuotaStatus = OpResult<'quota.status'>;
export type QuotaUsage = OpResult<'quota.usage'>['users'][string];
export const QUOTA_ENABLE_JOB = 'quota.enable';

const FAKE_USED_KB = 120 * 1024;
const fakeState = { on: false, limits: new Map<string, number>() };
/** Test hook: back to "quota off, no limits". */
export const resetFakeQuota = (on = false): void => {
	fakeState.on = on;
	fakeState.limits.clear();
};

const fakeAgent: AgentLike = {
	async call(op, params, opts) {
		await Promise.resolve();
		switch (op) {
			case 'quota.status':
				return {
					mount: '/',
					fstype: 'ext4',
					tools: fakeState.on,
					state: fakeState.on ? 'on' : 'off'
				} as never;
			case 'quota.enable':
				opts?.onEvent?.('log', {
					line: 'added usrjquota=aquota.user,jqfmt=vfsv1 to / in /etc/fstab'
				});
				opts?.onEvent?.('log', { line: 'user quota is on for /' });
				fakeState.on = true;
				return { ok: true } as never;
			case 'quota.set': {
				if (!fakeState.on) throw new Error('user quota is not on');
				const p = params as OpParams<'quota.set'>;
				if (p.limitMb === null) fakeState.limits.delete(p.user);
				else fakeState.limits.set(p.user, p.limitMb * 1024);
				return { ok: true } as never;
			}
			case 'quota.usage': {
				if (!fakeState.on) throw new Error('user quota is not on');
				const users: Record<string, QuotaUsage> = {};
				for (const [user, limitKb] of fakeState.limits)
					users[user] = {
						usedKb: user.includes('full') ? Math.round(limitKb * 0.95) : FAKE_USED_KB,
						limitKb,
						files: 42
					};
				return { users } as never;
			}
			default:
				throw new Error(`fake quota agent: ${op}`);
		}
	}
};

type Deps = { agent?: AgentLike };
const agentOf = (d: Deps) => d.agent ?? (fake() ? fakeAgent : agent);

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

/** Fill level of a limit, 0–100, for the bar and the 80/95 % notices. */
export const fillPercent = (u: Pick<QuotaUsage, 'usedKb' | 'limitKb'>): number =>
	u.limitKb > 0 ? Math.min(100, Math.round((u.usedKb / u.limitKb) * 100)) : 0;

/** What an app user takes against its limit; null when quota cannot say (off, agent down). */
export async function userDiskUse(
	user: string,
	d: Deps = {}
): Promise<{ usedBytes: number; limitBytes: number } | null> {
	const u = (await quotaUsage(d).catch(() => null))?.[user];
	return u ? { usedBytes: u.usedKb * 1024, limitBytes: u.limitKb * 1024 } : null;
}
