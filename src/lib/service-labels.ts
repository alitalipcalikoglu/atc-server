// Translated labels for raw systemd states (never show the backend word untranslated).
import * as m from '#lib/paraglide/messages.js';

const states: Record<string, () => string> = {
	active: m.services_state_active,
	inactive: m.services_state_inactive,
	failed: m.services_state_failed,
	activating: m.services_state_activating,
	deactivating: m.services_state_deactivating,
	reloading: m.services_state_reloading
};
export const stateLabel = (active: string): string => (states[active] ?? m.services_state_other)();

const enabledStates: Record<string, () => string> = {
	enabled: m.services_enabled_enabled,
	'enabled-runtime': m.services_enabled_enabled,
	disabled: m.services_enabled_disabled,
	static: m.services_enabled_static,
	masked: m.services_enabled_masked
};
export const enabledLabel = (enabled: string): string =>
	(enabledStates[enabled] ?? m.services_enabled_other)();

/** systemd's `Result=` of the last run, translated; unknown values are shown as they are. */
const resultLabels: Record<string, () => string> = {
	success: m.services_result_success,
	'exit-code': m.services_result_exit_code,
	signal: m.services_result_signal,
	'core-dump': m.services_result_core_dump,
	timeout: m.services_result_timeout,
	'start-limit-hit': m.services_result_start_limit,
	resources: m.services_result_resources,
	protocol: m.services_result_protocol,
	watchdog: m.services_result_watchdog
};
export const resultLabel = (result: string | null | undefined): string =>
	result ? (resultLabels[result]?.() ?? result) : m.docker_value_none();
