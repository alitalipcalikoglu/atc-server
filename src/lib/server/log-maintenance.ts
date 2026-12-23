// Log files the Settings › Maintenance tab manages through the agent: sizes, the configured limits
// (applied nightly and on save) and clearing. Pure wrappers over the `logs.*` agent ops.
import { agent as realAgent } from '#lib/server/agent/client.js';
import { getMaintenance, type MaintenanceSettings } from '#lib/server/maintenance-settings.js';
import { MB, type LogKind } from '#lib/maintenance.js';

type Agent = Pick<typeof realAgent, 'call'>;
export type LogUsage = {
	appsBytes: number;
	dockerBytes: number;
	journalBytes: number;
	/** Apps whose logs are neither limited nor cleared: their log folder is not in its safe layout. */
	skipped?: string[];
};

export function logUsage(parts?: LogKind[], a: Agent = realAgent): Promise<LogUsage> {
	return a.call('logs.usage', parts ? { parts } : {}, { timeoutMs: 30_000 });
}

/** Journald drop-in, app log rotation and container log truncation to the configured limits. */
export async function applyLogLimits(
	s: MaintenanceSettings = getMaintenance(),
	a: Agent = realAgent
): Promise<{ rotated: number; truncated: number; skipped?: string[] }> {
	await a.call(
		'logs.configure',
		{ journalDays: s.journalDays, journalMaxMb: s.journalMaxMb },
		{ timeoutMs: 120_000 }
	);
	const [apps, docker] = await Promise.all([
		a.call(
			'logs.trimApps',
			{ maxBytes: s.appLogsMaxMb * MB, keep: s.appLogsKeep },
			{ timeoutMs: 300_000 }
		),
		a.call('logs.trimDocker', { maxBytes: s.dockerLogsMaxMb * MB }, { timeoutMs: 300_000 })
	]);
	return {
		rotated: apps.rotated,
		truncated: docker.truncated,
		...(apps.skipped?.length ? { skipped: apps.skipped } : {})
	};
}

export async function clearLogs(
	target: LogKind,
	id?: string,
	a: Agent = realAgent
): Promise<{ freedBytes: number; skipped?: string[] }> {
	const r = await a.call('logs.clear', id ? { target, id } : { target }, { timeoutMs: 120_000 });
	return { freedBytes: r.freedBytes, ...(r.skipped?.length ? { skipped: r.skipped } : {}) };
}
