import { formatDateTime } from '#lib/format.js';
import type { Tone } from '#lib/components/app/tone.js';
import type { RunStatus } from '#lib/updates.js';
import * as m from '#lib/paraglide/messages.js';

const phaseLabels: Record<string, () => string> = {
	start: m.selfupdate_phase_start,
	backup: m.selfupdate_phase_backup,
	download: m.selfupdate_phase_download,
	build: m.selfupdate_phase_build,
	switch: m.selfupdate_phase_switch,
	verify: m.selfupdate_phase_verify
};
export const phaseLabel = (phase: string): string => phaseLabels[phase]?.() ?? phase;

export const runStatusLabels: Record<RunStatus, () => string> = {
	running: m.selfupdate_status_running,
	done: m.selfupdate_status_done,
	failed: m.selfupdate_status_failed,
	rolled_back: m.selfupdate_status_rolled_back,
	unknown: m.selfupdate_status_unknown
};
export const runStatusTones: Record<RunStatus, Tone> = {
	running: 'info',
	done: 'ok',
	failed: 'err',
	rolled_back: 'warn',
	unknown: 'muted'
};

/** The GitHub error of a check in the UI language; unknown messages are passed through. */
export function checkErrorText(message: string): string {
	if (/not found/i.test(message)) return m.selfupdate_error_not_found();
	const limited = /rate limit reached until (\S+)/i.exec(message);
	if (limited) return m.selfupdate_error_rate_limit({ time: formatDateTime(limited[1] ?? '') });
	const refused = /refused the request \((\d+)\)/i.exec(message);
	if (refused) return m.selfupdate_error_refused({ status: refused[1] ?? '' });
	return m.selfupdate_error_generic({ error: message });
}
