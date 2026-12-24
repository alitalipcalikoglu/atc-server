// A loop that looks again and again for as long as there is something to look at, and costs
// nothing when there is not. The memory limits of hosted apps are held by one (ops/pm2.ts).
//
// It used to be started only by the op that starts an app with a limit: after a restart of the
// agent (every update of the panel) nothing looked any more and the limits of every app that works
// in child processes were void until one of them was started again (audit 2026-12-23).

import { log } from './log.ts';

export type WatchLoop = {
	/** Starts the loop, or gives a running one its patience back; never a second loop. */
	arm: () => void;
	/** Whether it is looking. */
	armed: () => boolean;
	stop: () => void;
};

/**
 * `look` answers how many things it found to watch. The loop ends itself after `idleRounds` looks
 * in a row that found none: not after the first, because what it watches may still be coming up
 * (pm2 brings the apps back a while after the agent started). A look that fails says nothing about
 * what there is to watch: the loop goes on, slower each time up to `maxEveryMs`, and at the usual
 * pace again after the first look that works.
 */
/** The loop that holds the memory limits of hosted apps (ops/pm2.ts). */
export const LIMITS_LOOP = 'pm2-limits';
const named = new Map<string, WatchLoop>();
/**
 * Whether the loop of that name is looking; false as well when nothing made one. For who reports
 * it without loading what the loop watches (`agent.ping` and the memory limits of pm2).
 */
export const loopArmed = (name: string): boolean => named.get(name)?.armed() ?? false;

export function watchLoop(options: {
	/** Under which `loopArmed` finds it. */
	name?: string;
	look: () => Promise<number>;
	everyMs: number;
	idleRounds: number;
	maxEveryMs: number;
}): WatchLoop {
	const { look, everyMs, idleRounds, maxEveryMs } = options;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let running = false;
	let idle = 0;
	let wait = everyMs;
	const next = () => {
		timer = setTimeout(round, wait);
		timer.unref();
	};
	const round = () => {
		timer = null;
		void look().then(
			(found) => {
				wait = everyMs;
				idle = found > 0 ? 0 : idle + 1;
				if (!running) return;
				if (idle >= idleRounds) running = false;
				else next();
			},
			(err: unknown) => {
				// a look that fails is no quiet one: it used to leave no trace at all
				log.warn({ err, loop: options.name ?? 'unnamed' }, 'a watch round failed');
				wait = Math.min(wait * 2, maxEveryMs);
				if (running) next();
			}
		);
	};
	const loop: WatchLoop = {
		arm: () => {
			idle = 0;
			if (running) return;
			running = true;
			wait = everyMs;
			next();
		},
		armed: () => running,
		stop: () => {
			running = false;
			if (timer) clearTimeout(timer);
			timer = null;
		}
	};
	if (options.name) named.set(options.name, loop);
	return loop;
}
