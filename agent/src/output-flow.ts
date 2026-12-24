// How fast what programs write goes on to the panel. Each line was a frame of its own, written to
// the panel's socket whether or not the panel kept up: a script that wrote in a tight loop filled
// the event loops of the agent and of the panel, and what the panel had not read yet waited in the
// root agent's memory without a bound (audit 2026-12-23). Two things stand against it:
//   - a source that can wait (a child's pipe, an answer of the engine) is told to while more than
//     FLOW_PAUSE_BYTES wait for the panel: the program then waits in its own write;
//   - output that is shown to people is measured: of what comes faster than a log keeps, the first
//     lines of each second and the newest ones go on, and one line says how many did not.
import type { OpContext } from './ops/registry.ts';

/** Bytes waiting in the caller's socket above which a source is told to wait. */
export const FLOW_PAUSE_BYTES = 1024 * 1024;

type Pausable = { pause(): unknown; resume(): unknown };
export type Flow = Pick<OpContext, 'backlog' | 'onDrain' | 'signal'>;

/**
 * Returns what to call after each piece of `source` went to the caller: the source stops while too
 * much waits for the caller and goes on once it was read. It goes on too when the operation is
 * ended: a pipe nobody reads never closes, and what waits for its end would wait for ever.
 */
export function holdBack(flow: Flow, source: Pausable): () => void {
	let paused = false;
	const go = () => {
		if (!paused) return;
		paused = false;
		source.resume();
	};
	flow.signal.addEventListener('abort', go, { once: true });
	return () => {
		if (paused || flow.signal.aborted) return;
		if (!flow.backlog || !flow.onDrain || flow.backlog() <= FLOW_PAUSE_BYTES) return;
		paused = true;
		source.pause();
		flow.onDrain(go);
	};
}

/**
 * The same for a source that is read in a loop: a promise that ends when the caller has read what
 * waited (or the operation is over), nothing when little waits.
 */
export function caughtUp(flow: Flow): Promise<void> | undefined {
	if (flow.signal.aborted || !flow.backlog || !flow.onDrain) return undefined;
	if (flow.backlog() <= FLOW_PAUSE_BYTES) return undefined;
	const onDrain = flow.onDrain;
	return new Promise((resolve) => {
		const go = () => {
			flow.signal.removeEventListener('abort', go);
			resolve();
		};
		flow.signal.addEventListener('abort', go, { once: true });
		onDrain(go);
	});
}

export const FLOW_WINDOW_MS = 1000;
/** Lines of one window that go on as they come, and the characters they may have together. */
export const FLOW_HEAD_LINES = 1000;
export const FLOW_HEAD_CHARS = 256 * 1024;
/** Of what came after those in the window, the newest lines are kept: an error is said last. */
export const FLOW_TAIL_LINES = 200;
/** A line kept there is cut to this, as the panel's job log cuts its own. */
export const FLOW_TAIL_LINE_CHARS = 2048;

/** The line that tells of lines that were left out. */
export const gapLine = (count: number): string =>
	`-- ${count} ${count === 1 ? 'line' : 'lines'} left out: the output came faster than a log keeps`;

/**
 * Measures lines on their way to people. Within a window the first FLOW_HEAD_LINES go on at once;
 * of the rest the newest FLOW_TAIL_LINES follow when the window ends (or the output does), after
 * one line made by `gap` that says how many are missing between the two.
 */
export class LineMeter<T extends { line: string }> {
	private windowEnds = 0;
	private lines = 0;
	private chars = 0;
	/** The newest lines beyond the quota, as a ring that starts at `first`. */
	private tail: T[] = [];
	private first = 0;
	private left = 0;
	private timer: NodeJS.Timeout | null = null;

	constructor(
		private readonly emit: (item: T) => void,
		private readonly gap: (count: number) => T,
		private readonly now: () => number = Date.now
	) {}

	push(item: T): void {
		const now = this.now();
		if (now >= this.windowEnds) {
			this.flush();
			this.windowEnds = now + FLOW_WINDOW_MS;
			this.lines = 0;
			this.chars = 0;
		}
		const size = item.line.length;
		if (
			this.tail.length === 0 &&
			this.lines < FLOW_HEAD_LINES &&
			this.chars + size <= FLOW_HEAD_CHARS
		) {
			this.lines++;
			this.chars += size;
			return void this.emit(item);
		}
		const kept =
			size > FLOW_TAIL_LINE_CHARS
				? { ...item, line: item.line.slice(0, FLOW_TAIL_LINE_CHARS) }
				: item;
		if (this.tail.length < FLOW_TAIL_LINES) this.tail.push(kept);
		else {
			this.tail[this.first] = kept;
			this.first = (this.first + 1) % FLOW_TAIL_LINES;
			this.left++;
		}
		this.timer ??= setTimeout(() => this.flush(), Math.max(1, this.windowEnds - now));
	}

	/** What waits goes on now: at the end of a window and at the end of the output. */
	flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		if (this.tail.length === 0) return;
		const tail = this.tail;
		const first = this.first;
		const left = this.left;
		this.tail = [];
		this.first = 0;
		this.left = 0;
		// what follows the quota within the window stays behind it, also after this
		this.windowEnds = 0;
		if (left > 0) this.emit(this.gap(left));
		for (let i = 0; i < tail.length; i++) this.emit(tail[(first + i) % tail.length]!);
	}
}
