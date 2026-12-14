// Client-safe helpers for the services pages: protected units, action list and status tones.
import type { ActionResult } from '$app/forms';
import type { Tone } from '#lib/components/app/tone.js';

/** Units the panel never offers stop/disable for (the agent refuses them too). */
export const PROTECTED_UNITS: readonly string[] = ['atc-agent.service', 'atc-panel.service'];
export const isProtectedUnit = (name: string): boolean => PROTECTED_UNITS.includes(name);

export const SERVICE_ACTIONS = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

/** Actions that interrupt or remove a service from boot: always behind the themed confirm. */
export const CONFIRMED_ACTIONS: readonly ServiceAction[] = ['stop', 'restart', 'disable'];
const PROTECTED_ACTIONS: readonly ServiceAction[] = ['stop', 'disable'];
export const isActionAllowed = (name: string, action: ServiceAction): boolean =>
	!(isProtectedUnit(name) && PROTECTED_ACTIONS.includes(action));

export function activeTone(active: string): Tone {
	if (active === 'active') return 'ok';
	if (active === 'failed') return 'err';
	if (active === 'activating' || active === 'deactivating' || active === 'reloading') return 'warn';
	return 'muted';
}

/** Journal priority (syslog 0-7) to a tone: <= 3 error, 4 warning, otherwise none. */
export function priorityTone(priority: number): Tone | null {
	if (priority <= 3) return 'err';
	if (priority === 4) return 'warn';
	return null;
}

export const JOURNAL_LINE_OPTIONS = [100, 500, 2000] as const;
export const JOURNAL_MAX_CLIENT_LINES = 5000;

/** One line of a LogView: journal entries and job output both map to this. */
export type LogRow = {
	id: number;
	time?: string;
	source?: string;
	text: string;
	tone?: Tone | null;
	/** Bold word before the text, e.g. the translated priority name. */
	prefix?: string;
};

/** Result of a form action as seen by `use:enhance` callbacks. */
export type ActionOutcome = ActionResult<
	Record<string, unknown> | undefined,
	Record<string, unknown> | undefined
>;
