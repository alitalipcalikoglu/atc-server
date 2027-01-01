// Apps and containers that stop on their own or keep restarting. pm2 and Docker only say what is so
// right now, so the last minutes are remembered here (one look a minute). Stopping something by
// hand, a deploy and a single restart are not told.
import { youngerThan } from '#lib/shared/age.js';
import { fire, getRules, openKeys, resolve, resolveMissing } from '#lib/server/notify/events.js';
import { say, type EventText, type EventTextId } from '#lib/server/notify/text.js';
import type { Db } from '#lib/server/db/index.js';

type Deps = { db?: Db; now?: () => Date };
/** Restarts within this time... */
export const LOOP_MINUTES = 10;
/** ...as often as this are a loop. */
export const LOOP_RESTARTS = 3;

const restarts = new Map<string, { at: number; n: number }[]>();
/** Containers seen running at an earlier look. */
const running = new Set<string>();
/** Whether the containers were looked at since the panel started. */
let looked = false;
/** pm2's own restart counters at the last look: what grew since is this minute's restarts. */
const counters = new Map<string, number>();
export function forgetCrashes(): void {
	missing.clear();
	unhealthy.clear();
	restarts.clear();
	running.clear();
	counters.clear();
	looked = false;
}

/** Keeps the readings of the last minutes and returns how much they add up to. */
function recent(key: string, n: number, now: number): number {
	const list = (restarts.get(key) ?? []).filter((r) =>
		youngerThan(r.at, LOOP_MINUTES * 60_000, now)
	);
	list.push({ at: now, n });
	restarts.set(key, list);
	return list.reduce((sum, r) => sum + r.n, 0);
}
const forgetOthers = (prefix: string, live: Set<string>): void => {
	for (const key of restarts.keys())
		if (key.startsWith(prefix) && !live.has(key)) restarts.delete(key);
};

// ---- apps (pm2) ----------------------------------------------------------------------------------
export type AppState = {
	id: string;
	name: string;
	status: string | null;
	restarts: number;
	/** The panel started it and nobody took it out of pm2: without a status it is lost. */
	expected?: boolean;
};
/** Looks in a row without the app in pm2's list, by app: one look may fall into a restart of pm2. */
const missing = new Map<string, number>();
const LOST_LOOKS = 2;

export function evaluateAppCrashes(apps: readonly AppState[], deps: Deps = {}): void {
	if (!getRules(deps.db).notifyCrashes) {
		// restarts while nobody looked are not restarts of the last minutes: counted at the next
		// look, two weeks of them were told as an app that keeps restarting
		counters.clear();
		restarts.clear();
		missing.clear();
		resolveMissing('app.crashed', [], () => say('crash_rule_off'), deps);
		return;
	}
	const now = (deps.now ?? (() => new Date()))().getTime();
	const live = new Set<string>();
	// one question for all of them: an app that is well has nothing to close
	const known = { ...deps, open: openKeys('app.crashed', deps.db) };
	for (const a of apps) {
		const key = `app:${a.id}`;
		live.add(key);
		const before = counters.get(key);
		counters.set(key, a.restarts);
		// a smaller count: the process was made anew (a deploy)
		const grown = before === undefined || a.restarts < before ? 0 : a.restarts - before;
		const loops = recent(key, grown, now);
		const told = (
			title: EventTextId & ('app_stopped' | 'app_loops' | 'app_lost'),
			body: EventText
		) =>
			fire(
				'app.crashed',
				a.id,
				{
					severity: 'critical',
					title: say(title, { name: a.name }),
					body,
					data: { app: a.id, status: a.status, restarts: a.restarts }
				},
				deps
			);
		const gone = a.status === null && a.expected ? (missing.get(key) ?? 0) + 1 : 0;
		if (gone) missing.set(key, gone);
		else missing.delete(key);
		if (a.status === 'errored') told('app_stopped', say('app_stopped_body'));
		// before: an app that did not come back with pm2, or whose process was removed
		// outside the panel, counted as stopped by hand: no alert, and an open one was closed
		else if (gone >= LOST_LOOKS) told('app_lost', say('app_lost_body'));
		else if (gone) continue;
		else if (a.status === 'stopped' || a.status === null)
			resolve('app.crashed', a.id, { title: say('app_by_hand', { name: a.name }) }, known);
		else if (loops >= LOOP_RESTARTS)
			told('app_loops', say('loops_body', { count: loops, minutes: LOOP_MINUTES }));
		else if (loops === 0 && a.status === 'online')
			resolve('app.crashed', a.id, { title: say('app_steady', { name: a.name }) }, known);
	}
	forgetOthers('app:', live);
	for (const key of counters.keys()) if (!live.has(key)) counters.delete(key);
	for (const key of missing.keys()) if (!live.has(key)) missing.delete(key);
	resolveMissing(
		'app.crashed',
		apps.map((a) => a.id),
		(k) => say('crash_gone', { name: k }),
		deps
	);
}

// ---- containers (Docker) -------------------------------------------------------------------------
export type ContainerState = { name: string; state: string; status: string };

/** Looks in a row (one a minute) a container's own health check has to fail before it is told. */
export const UNHEALTHY_LOOKS = 5;
const unhealthy = new Map<string, number>();
/**
 * Containers whose own health check fails. Docker goes on running them and says so only in the
 * status text ("Up 3 hours (unhealthy)"): the panel showed the word and told nobody.
 * A few failed checks in a row are a slow start or a busy minute.
 */
export function evaluateContainerHealth(
	containers: readonly ContainerState[],
	deps: Deps = {}
): void {
	if (!getRules(deps.db).notifyCrashes) {
		unhealthy.clear();
		resolveMissing('container.unhealthy', [], () => say('crash_rule_off'), deps);
		return;
	}
	const known = { ...deps, open: openKeys('container.unhealthy', deps.db) };
	const seen = new Set<string>();
	for (const c of containers) {
		seen.add(c.name);
		if (c.state !== 'running' || !/\(unhealthy\)/.test(c.status)) {
			unhealthy.delete(c.name);
			// "health: starting" after a restart says nothing yet: the alert waits for an answer
			if (c.state === 'running' && /\(healthy\)/.test(c.status))
				resolve(
					'container.unhealthy',
					c.name,
					{ title: say('container_healthy', { name: c.name }) },
					known
				);
			continue;
		}
		const looks = (unhealthy.get(c.name) ?? 0) + 1;
		unhealthy.set(c.name, looks);
		if (looks >= UNHEALTHY_LOOKS)
			fire(
				'container.unhealthy',
				c.name,
				{
					severity: 'warning',
					title: say('container_unhealthy', { name: c.name }),
					body: say('container_unhealthy_body'),
					data: { name: c.name }
				},
				deps
			);
	}
	for (const name of unhealthy.keys()) if (!seen.has(name)) unhealthy.delete(name);
	// stopped or removed: what its check said is no state of anything any more
	resolveMissing(
		'container.unhealthy',
		containers.filter((c) => c.state === 'running').map((c) => c.name),
		(k) => say('container_not_running', { name: k }),
		deps
	);
}

/** The exit code in Docker's own words: "Exited (1) 3 minutes ago". */
export function exitCode(status: string): number | null {
	const m = /^Exited \((\d+)\)/.exec(status);
	return m ? Number(m[1]) : null;
}
/** Ended in order (0) or by a signal that a stop sends (Ctrl-C, TERM, KILL). */
const STOPPED = new Set([0, 130, 137, 143]);
/** Up for less than a minute: started since the last look. */
const justStarted = (status: string): boolean =>
	/^Up (Less than a second|\d+ seconds?)\b/.test(status);

/** Made by the panel to try a backup or to load a file into: the work they are for says how it went. */
const HELPER = /^atc-trial-|-restoring$/;

/**
 * A container that ended by itself, seen running at an earlier look, or one that Docker keeps
 * starting. One that ended while the panel itself was not running (an update, a restart of the
 * server) was seen by no look: it is told too, at the second one, so that Docker has the time to
 * start it again; what had ended before that is old news. `ask.killedForMemory` tells a 137 of the
 * kernel from the one of a stop.
 */
export async function evaluateContainerCrashes(
	containers: readonly ContainerState[],
	ask: {
		killedForMemory: (name: string) => Promise<boolean>;
		/** Told to stop, by the panel or on the server: no crash, whatever code it ended with. */
		stopAsked: (name: string) => Promise<boolean>;
		/** When it ended; null when that is not known. */
		endedAt: (name: string) => Promise<Date | null>;
		/** The last sign of life of the panel before this start; null when there is none. */
		lastAlive: () => Date | null;
	},
	deps: Deps = {}
): Promise<void> {
	const first = !looked;
	looked = true;
	if (!getRules(deps.db).notifyCrashes) {
		// what ends while nobody is told is no news when the rule is on again
		running.clear();
		forgetOthers('container:', new Set());
		resolveMissing('container.crashed', [], () => say('crash_rule_off'), deps);
		return;
	}
	const now = (deps.now ?? (() => new Date()))().getTime();
	const live = new Set<string>();
	const told = (name: string, title: EventText, body: EventText) =>
		fire('container.crashed', name, { severity: 'critical', title, body, data: { name } }, deps);
	// one question for all of them: a container that is well has nothing to close
	const known = { ...deps, open: openKeys('container.crashed', deps.db) };
	const alive = first ? ask.lastAlive() : null;
	for (const c of containers) {
		if (HELPER.test(c.name)) continue;
		const key = `container:${c.name}`;
		live.add(key);
		const starts = recent(key, c.state === 'restarting' || justStarted(c.status) ? 1 : 0, now);
		if (starts >= LOOP_RESTARTS) {
			running.add(key);
			told(
				c.name,
				say('container_loops', { name: c.name }),
				say('container_loops_body', { minutes: LOOP_MINUTES })
			);
			continue;
		}
		if (c.state === 'running' || c.state === 'restarting') {
			running.add(key);
			if (starts === 0)
				resolve(
					'container.crashed',
					c.name,
					{ title: say('container_steady', { name: c.name }) },
					known
				);
			continue;
		}
		const code = exitCode(c.status);
		if (c.state !== 'exited' || code === null) continue;
		if (alive && !running.has(key)) {
			const ended = code === 0 ? null : await ask.endedAt(c.name);
			if (ended && ended > alive) running.add(key);
			continue;
		}
		if (!running.delete(key)) continue;
		if (code === 137 && (await ask.killedForMemory(c.name)))
			told(c.name, say('container_stopped', { name: c.name }), say('container_memory_body'));
		else if (!STOPPED.has(code) && !(await ask.stopAsked(c.name)))
			told(
				c.name,
				say('container_stopped', { name: c.name }),
				say('container_stopped_body', { code })
			);
		else
			resolve(
				'container.crashed',
				c.name,
				{ title: say('container_by_hand', { name: c.name }) },
				known
			);
	}
	forgetOthers('container:', live);
	for (const key of running) if (!live.has(key)) running.delete(key);
	resolveMissing(
		'container.crashed',
		containers.map((c) => c.name),
		(k) => say('crash_gone', { name: k }),
		deps
	);
}
