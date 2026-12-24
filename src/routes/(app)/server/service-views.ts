import * as m from '#lib/paraglide/messages.js';

/** The tabs inside Server › Services. */
export const viewLabels = {
	services: m.services_tab_services,
	processes: m.services_tab_processes,
	updates: m.services_tab_updates
};

/** The views inside Server › Settings: one category of settings each. */
export const SETTINGS_VIEWS = ['general', 'updates', 'power'] as const;
export type SettingsView = (typeof SETTINGS_VIEWS)[number];
export const settingsView = (asked: string | null): SettingsView =>
	SETTINGS_VIEWS.find((v) => v === asked) ?? 'general';
export const settingsViewLabels = {
	general: m.server_settings_view_general,
	updates: m.server_settings_view_updates,
	power: m.server_settings_view_power
};
