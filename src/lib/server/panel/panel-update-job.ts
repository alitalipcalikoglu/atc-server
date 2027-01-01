// The panel's own update as a tray entry: it runs in the agent (and restarts the panel), so the job
// registry never holds it. Listed while it runs and for a while after it ended, so closing its
// window sends it to the background like every other job.
import { PANEL_UPDATE_KIND, panelUpdateJobId, type JobSummary } from '#lib/jobs.js';
import { lastUpdate, updateStatus } from '#lib/server/panel/updates.js';
import type { AgentLike } from '#lib/server/agent/client.js';

/** How long a finished update stays in the tray. */
const KEEP_MS = 6 * 3600_000;

export async function panelUpdateJobs(
	deps: { agent?: AgentLike; now?: Date; last?: ReturnType<typeof lastUpdate> } = {}
): Promise<JobSummary[]> {
	const last = deps.last === undefined ? lastUpdate() : deps.last;
	const now = deps.now ?? new Date();
	if (!last || now.getTime() - Date.parse(last.startedAt) > KEEP_MS) return [];
	const st = await updateStatus(last.id, { agent: deps.agent }).catch(() => null);
	if (!st || st.status === 'unknown') return [];
	const running = st.status === 'running';
	return [
		{
			id: panelUpdateJobId(last.id),
			kind: PANEL_UPDATE_KIND,
			status: running ? 'running' : st.status === 'done' ? 'ok' : 'failed',
			startedAt: last.startedAt,
			// the agent stamps the run at every change: the last stamp of an ended run is its end
			finishedAt: running ? null : (st.at ?? last.startedAt),
			error: running || st.status === 'done' ? null : (st.error ?? st.status),
			notReady: [],
			warnings: [],
			cancellable: false
		}
	];
}
