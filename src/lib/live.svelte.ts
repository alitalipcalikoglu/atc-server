// The browser side of /api/live: one stream per tab. A unit's new state is kept here and shown
// at once wherever the unit's state is shown (no request); other changes reload only the data of
// the scopes they touch, a moment later and together. Right after this tab reloaded its own data
// (its own action) the echo of that action is skipped.
import { invalidate, invalidateAll } from '$app/navigation';
import { SvelteMap } from 'svelte/reactivity';
import { createSseClient } from '#lib/sse-client.svelte.js';
import { REFRESH, type RefreshScope } from '#lib/refresh.js';

export type UnitLive = { active: string; enabled: string };

/** Scope reloads that come close together are done once. */
const GATHER_MS = 300;
/** An own action reloads everything itself; its echo from the stream is not needed. */
const ECHO_MS = 1500;
/** While a dialog is open, a waiting reload looks again this often (no request, a DOM check). */
const DIALOG_WAIT_MS = 1000;
const dialogOpen = (): boolean =>
	document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
/** The user is typing in a form on the page: its data reloads once the field is left. */
const editing = (): boolean => {
	const el = document.activeElement;
	return el !== null && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.closest('form') !== null;
};
/** Container changes touch the Docker pages and the home tiles. */
const CONTAINER_SCOPES: RefreshScope[] = [
	'docker',
	'container',
	'store',
	'databases',
	'database',
	'home'
];
/** A pm2 app that exits or restarts on its own: the app pages, uptime and the home tiles. */
const PM2_SCOPES: RefreshScope[] = ['apps', 'app', 'uptime', 'home'];

const units = new SvelteMap<string, UnitLive>();
const sse = createSseClient();
let stop: (() => void) | null = null;
let refreshedAt = 0;
let waiting: RefreshScope[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

/** Every scope waiting came from this session's own actions. */
let ownOnly = true;

function reload(scopes: readonly RefreshScope[], self = false): void {
	if (!self) ownOnly = false;
	for (const s of scopes) if (s in REFRESH && !waiting.includes(s)) waiting.push(s);
	if (timer || waiting.length === 0) return;
	const flush = (): void => {
		// an open dialog or a field being filled keeps its form: the data reloads afterwards
		if (dialogOpen() || editing()) {
			timer = setTimeout(flush, DIALOG_WAIT_MS);
			return;
		}
		timer = undefined;
		const now = waiting;
		const echo = ownOnly;
		waiting = [];
		ownOnly = true;
		// only this session's own change, which the page has just reloaded after: nothing new
		if (echo && Date.now() - refreshedAt < ECHO_MS) return;
		for (const s of now) void invalidate(REFRESH[s]);
	};
	timer = setTimeout(flush, GATHER_MS);
}

const parse = (data: string): Record<string, unknown> | null => {
	try {
		const v: unknown = JSON.parse(data);
		return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
	} catch {
		return null;
	}
};

export const live = {
	/** Opens the stream once for the whole app; the layout calls it. */
	start(): () => void {
		if (stop) return stop;
		const close = sse.start(() => '/api/live', {
			// what changed while the stream was away is not known: the pages' own data counts again
			onopen: () => units.clear(),
			// a panel that answers and still refuses the stream: the session ended. The page's own
			// data is asked for once, which leads to the sign-in. One that does not answer (it is
			// restarting) is left alone: a reload would put the browser's error page there.
			onstuck: () =>
				void fetch('/api/health', { cache: 'no-store' }).then(
					(r) => (r.ok ? invalidateAll() : undefined),
					() => undefined
				),
			events: {
				unit: (data) => {
					const e = parse(data);
					if (!e || typeof e.name !== 'string' || typeof e.active !== 'string') return;
					units.set(e.name, {
						active: e.active,
						enabled: typeof e.enabled === 'string' ? e.enabled : 'unknown'
					});
				},
				// what the server saw happen: right after an own action, the echo of that action
				container: () => reload(CONTAINER_SCOPES, true),
				pm2: () => reload(PM2_SCOPES, true),
				vpn: () => reload(['server'], true),
				scopes: (data) => {
					const e = parse(data);
					const scopes = e?.scopes;
					if (Array.isArray(scopes))
						reload(
							scopes.filter((s): s is RefreshScope => typeof s === 'string'),
							e?.self === true
						);
				}
			}
		});
		stop = () => {
			close();
			stop = null;
			units.clear();
		};
		return stop;
	},
	/** The unit's newest known state; `fallback` (the page's data) until something changes. */
	unit<T extends UnitLive>(name: string, fallback: T): T {
		const u = units.get(name);
		return u ? { ...fallback, ...u } : fallback;
	},
	/** The state an action of this tab answered with. */
	setUnit(name: string, state: UnitLive): void {
		units.set(name, state);
	},
	/** This tab just reloaded all its data: the stream's echo of the same change is skipped. */
	refreshed(): void {
		refreshedAt = Date.now();
	},
	get connected(): boolean {
		return sse.connected;
	}
};
