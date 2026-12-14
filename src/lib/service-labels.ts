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
