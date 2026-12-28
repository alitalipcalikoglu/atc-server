// The tabs of the settings page, for the page and its server side.

export const SETTINGS_TABS = {
	general: { sudo: false },
	account: { sudo: false },
	security: { sudo: false },
	// who may come in, and what each may do
	users: { sudo: true },
	// deletes records
	maintenance: { sudo: true },
	// starts upgrade jobs
	dependencies: { sudo: true },
	updates: { sudo: true },
	// the DNS provider can open records on the user's domains
	dns: { sudo: true },
	// API keys reach everything their scopes name
	api: { sudo: true },
	// who did what from where: as sensitive as the actions themselves
	audit: { sudo: true }
} as const satisfies Record<string, { sudo: boolean }>;

export type SettingsTab = keyof typeof SETTINGS_TABS;
export const SETTINGS_TAB_IDS = Object.keys(SETTINGS_TABS) as SettingsTab[];

/** The tab an address names; a missing or unknown name shows the first one. */
export const settingsTab = (name: string | null): SettingsTab =>
	SETTINGS_TAB_IDS.find((t) => t === name) ?? 'general';
