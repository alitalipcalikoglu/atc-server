// The agent of the browser tests for disk limits: quota is off until switched on; every app user
// uses 120 MB, one whose id has "full" in it 95 %.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { OpParams } from '#lib/shared/agent/ops.js';
import type { QuotaUsage } from './disk-quota.js';

const FAKE_USED_KB = 120 * 1024;
const fakeState = { on: false, limits: new Map<string, number>() };

export const fakeAgent: AgentLike = {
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
