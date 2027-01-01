// pm2 keeps running from the release it was started from: an update leaves it alone so that the apps
// stay up. This moves it to the active release when the user asks for it.
import { appOfProcess } from '#lib/server/apps/app-names.js';
import { JobConflictError, listJobs, startJob, type Job } from '#lib/server/platform/jobs.js';
import { agentOf } from '#lib/server/agent/agent-of.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import * as m from '#lib/paraglide/messages.js';

export const PM2_RENEW_JOB = 'panel.pm2';
/**
 * Moves pm2 to the active release: its daemon restarts and with it every app, for some seconds. Not
 * while something is deployed, whose health check would fail and take the new release back.
 */
export function renewPm2(deps: { agent?: AgentLike } = {}): Job {
	const deploy = listJobs().find((j) => j.status === 'running' && j.kind.startsWith('deploy:'));
	if (deploy) throw new JobConflictError(deploy.kind, deploy.id);
	return startJob(
		PM2_RENEW_JOB,
		async (emit) => {
			emit(m.selfupdate_pm2_renew_started());
			const r = await agentOf(deps).call('pm2.renew', {}, { timeoutMs: 6 * 60_000 });
			if (r.missing.length > 0)
				throw new Error(
					m.selfupdate_pm2_renew_missing({
						apps: r.missing.map((n) => appOfProcess(n) ?? n).join(', ')
					})
				);
			emit(m.selfupdate_pm2_renew_done());
			return { ok: true };
		},
		{ exclusive: true }
	);
}
