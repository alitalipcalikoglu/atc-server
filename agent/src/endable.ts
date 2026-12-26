// A command that can be ended, with all it started: the group gets SIGTERM, SIGKILL after a grace,
// and after another one it is let go, because a process stuck in the kernel on a dead disk takes
// neither. Six runners had this each for itself and differed where nobody had meant it: one did not
// hear a cancel that came before it listened, two said nothing of why they ended (quality review
// 2026-12-26). What a runner reads and what it answers stays its own.
import type { ChildProcess } from 'node:child_process';

/** After SIGTERM a command has this long to end, then it is killed; then it is let go. */
export const EXEC_KILL_GRACE_MS = 5000;

/** `ended`: by its own runner, which has heard enough or can do nothing with the rest. */
export type Ending = 'timeout' | 'cancelled' | 'ended';

export type Endable = {
	/** Why it was told to end; null while it was not. */
	readonly why: Ending | null;
	/** Tells it to end; a second time changes nothing. */
	end: (why?: Ending) => void;
	/** Kills it at once, without a word before. */
	kill: () => void;
	/** The runner has its answer: no timer and no listener is left. */
	over: () => void;
};

/** `child` was started `detached`: it leads a group of its own. */
export function endable(
	child: ChildProcess,
	o: {
		signal?: AbortSignal;
		timeoutMs?: number;
		/** From SIGTERM to SIGKILL. */
		graceMs?: number;
		/** From SIGKILL until it is let go; null: its end is waited for, however long that is. */
		letGoMs?: number | null;
		/** It was told to end, for the first time. */
		onEnding?: (why: Ending) => void;
		/** It did not go: its output is closed, and the runner answers without it. */
		onLetGo?: () => void;
	}
): Endable {
	const timers: NodeJS.Timeout[] = [];
	let why: Ending | null = null;
	let isOver = false;
	const signalGroup = (signal: NodeJS.Signals): void => {
		try {
			if (child.pid) process.kill(-child.pid, signal);
		} catch {
			/* already gone */
		}
	};
	const letGo = (): void => {
		child.stdout?.destroy();
		child.stderr?.destroy();
		child.unref();
		o.onLetGo?.();
	};
	const grace = o.graceMs ?? EXEC_KILL_GRACE_MS;
	const end = (reason: Ending = 'ended'): void => {
		if (why || isOver) return;
		why = reason;
		signalGroup('SIGTERM');
		timers.push(
			setTimeout(() => {
				signalGroup('SIGKILL');
				if (o.letGoMs !== null) timers.push(setTimeout(letGo, o.letGoMs ?? grace));
			}, grace)
		);
		o.onEnding?.(reason);
	};
	const cancelled = (): void => end('cancelled');
	if (o.timeoutMs !== undefined) timers.push(setTimeout(() => end('timeout'), o.timeoutMs));
	o.signal?.addEventListener('abort', cancelled, { once: true });
	// cancelled before anybody listened: the listener would never hear of it
	if (o.signal?.aborted) cancelled();
	return {
		get why() {
			return why;
		},
		end,
		kill: () => signalGroup('SIGKILL'),
		over: () => {
			isOver = true;
			for (const t of timers) clearTimeout(t);
			o.signal?.removeEventListener('abort', cancelled);
		}
	};
}
