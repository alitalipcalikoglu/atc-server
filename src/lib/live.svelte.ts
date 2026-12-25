// The browser side of /api/live: one stream per tab. A unit's new state is kept here and shown
// at once wherever the unit's state is shown (no request); other changes reload only the data of
// the scopes they touch, a moment later and together. Right after this tab reloaded its own data
// (its own action) the echo of that action is skipped. A scope is loaded again at most once per
// gap (`reload-gate.ts`), one load at a time. A stream that comes back has the open page load its
// data once: what changed while it was away was never told.
import { invalidate, invalidateAll } from '$app/navigation';
import { createKnownJobs } from '#lib/known-jobs.js';
import { createReloadGate } from '#lib/reload-gate.js';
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
	'mail',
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
const gate = createReloadGate();
/** A reload this stream started is on its way: the next one waits for it, and there is one. */
let loading = false;
/** Whether the stream has been open before: a later open is one that came back. */
let opened = false;
/** The unit states from before the stream came back, kept until the page's data is new. */
let stale: [string, UnitLive][] | null = null;

/** The jobs whose end the page has loaded its data for (see known-jobs.ts). */
const jobs = createKnownJobs();

function schedule(): void {
	if (timer || loading || waiting.length === 0) return;
	const now = Date.now();
	const soonest = Math.min(...waiting.map((s) => gate.wait(s, now)));
	timer = setTimeout(flush, Math.max(GATHER_MS, soonest));
}

function flush(): void {
	timer = undefined;
	if (loading || waiting.length === 0) return;
	// an open dialog or a field being filled keeps its form: the data reloads afterwards
	if (dialogOpen() || editing()) {
		timer = setTimeout(flush, DIALOG_WAIT_MS);
		return;
	}
	// only this session's own change, which the page has just reloaded after: nothing new
	if (ownOnly && Date.now() - refreshedAt < ECHO_MS) {
		waiting = [];
		return;
	}
	const now = Date.now();
	const ready = waiting.filter((s) => gate.wait(s, now) === 0);
	waiting = waiting.filter((s) => !ready.includes(s));
	if (waiting.length === 0) ownOnly = true;
	if (ready.length === 0) return schedule();
	for (const s of ready) gate.done(s, now);
	jobs.settle();
	const before = stale;
	stale = null;
	loading = true;
	void Promise.all(ready.map((s) => invalidate(REFRESH[s])))
		.catch(() => undefined)
		.then(() => {
			loading = false;
			// the page's data is from after the gap now: a state from before it says nothing more
			if (before) for (const [name, u] of before) if (units.get(name) === u) units.delete(name);
			schedule();
		});
}

function reload(scopes: readonly RefreshScope[], self = false): void {
	if (!self) ownOnly = false;
	for (const s of scopes) if (s in REFRESH && !waiting.includes(s)) waiting.push(s);
	schedule();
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
			// What changed while the stream was away is not known. The page stayed on its old data
			// and the unit states were dropped at once, back to that old data (audit 2026-12-23):
			// the open page loads its data once, under the same rules as any other reload, and
			// the states are let go of when it has come.
			onopen: () => {
				if (!opened) {
					opened = true;
					return;
				}
				stale = [...units];
				reload(Object.keys(REFRESH) as RefreshScope[]);
			},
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
					const ended = Array.isArray(e?.jobs)
						? e.jobs.filter((j): j is string => typeof j === 'string')
						: [];
					// the end of jobs this page has loaded everything again for already
					if (ended.length > 0 && ended.every((j) => jobs.isDone(j))) return;
					for (const j of ended) jobs.wait(j);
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
			opened = false;
			stale = null;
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
	/**
	 * Jobs this tab saw end. A job always changes something on the server, and the page must show
	 * it: all its data is loaded again, at once and under an open window too, once per job
	 * whoever tells of its end.
	 */
	jobsEnded(ids: readonly string[]): void {
		const fresh = ids.filter((id) => !jobs.isDone(id));
		if (fresh.length === 0) return;
		for (const id of fresh) jobs.done(id);
		// everything is loaded: nothing of what waited is left to load
		clearTimeout(timer);
		timer = undefined;
		waiting = [];
		ownOnly = true;
		jobs.dropWaiting();
		refreshedAt = Date.now();
		void invalidateAll();
	},
	get connected(): boolean {
		return sse.connected;
	}
};
