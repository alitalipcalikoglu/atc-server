// Log files the Settings › Maintenance tab manages through the agent: sizes, the configured limits
// (applied nightly and on save) and clearing. Pure wrappers over the `logs.*` agent ops.
import { agent as realAgent } from '#lib/server/agent/client.js';
import {
	getMaintenance,
	type MaintenanceSettings
} from '#lib/server/panel/maintenance-settings.js';
import { MB, type LogKind } from '#lib/maintenance.js';

type Agent = Pick<typeof realAgent, 'call'>;
export type LogUsage = {
	appsBytes: number;
	dockerBytes: number;
	journalBytes: number | null;
	/** Apps whose logs are neither limited nor cleared: their log folder is not in its safe layout. */
	skipped?: string[];
};

export function logUsage(parts?: LogKind[], a: Agent = realAgent): Promise<LogUsage> {
	return a.call('logs.usage', parts ? { parts } : {}, { timeoutMs: 30_000 });
}

export type LogTrim = {
	rotated: number;
	truncated: number;
	/** Rotated without a copy: the disk had no room for one. */
	emptied?: number;
	/** Files that could not be limited, each with its reason. */
	failed?: string[];
	skipped?: string[];
};

/** Journald drop-in, app log rotation and container log truncation to the configured limits. */
export async function applyLogLimits(
	s: MaintenanceSettings = getMaintenance(),
	a: Agent = realAgent
): Promise<LogTrim> {
	await a.call(
		'logs.configure',
		{ journalDays: s.journalDays, journalMaxMb: s.journalMaxMb },
		{ timeoutMs: 120_000 }
	);
	return trimLogs(s, a);
}

/**
 * The size limits of app and container logs alone: a look at the sizes, work only for a file
 * above its limit. Runs every five minutes, because an app that writes a lot fills the disk
 * long before the night comes (audit 2026-12-23); journald keeps its own limit by itself.
 */
export async function trimLogs(
	s: MaintenanceSettings = getMaintenance(),
	a: Agent = realAgent
): Promise<LogTrim> {
	const [apps, docker] = await Promise.all([
		a.call(
			'logs.trimApps',
			{ maxBytes: s.appLogsMaxMb * MB, keep: s.appLogsKeep },
			{ timeoutMs: 300_000 }
		),
		a.call('logs.trimDocker', { maxBytes: s.dockerLogsMaxMb * MB }, { timeoutMs: 300_000 })
	]);
	const failed = [...(apps.failed ?? []), ...(docker.failed ?? [])];
	return {
		rotated: apps.rotated,
		truncated: docker.truncated,
		...(apps.emptied ? { emptied: apps.emptied } : {}),
		...(failed.length ? { failed } : {}),
		...(apps.skipped?.length ? { skipped: apps.skipped } : {})
	};
}

export async function clearLogs(
	target: LogKind,
	id?: string,
	a: Agent = realAgent
): Promise<{ freedBytes: number | null; skipped?: string[] }> {
	const r = await a.call('logs.clear', id ? { target, id } : { target }, { timeoutMs: 120_000 });
	return { freedBytes: r.freedBytes, ...(r.skipped?.length ? { skipped: r.skipped } : {}) };
}
