// Turns by a name: work of one name goes one after another, in the order it came, and work that a
// turn does itself (a deploy inside a restore) is part of it. Which one guards what, and in which
// order they are taken inside each other: docs/DEVELOPMENT.md.
import { AsyncLocalStorage } from 'node:async_hooks';

/** `over`: not taken yet, or given back. */
type Held = { key: string; over: boolean; outer: Held | undefined };
type Take = () => Promise<void>;

/** Tests: a panel that ended in the middle of its work has no turns at its next start. */
export const resetTurns = (): void => started.forEach((reset) => reset());
const started: (() => void)[] = [];

export function keyedTurns() {
	const tails = new Map<string, Promise<void>>();
	const holder = new AsyncLocalStorage<Held>();
	started.push(() => tails.clear());

	/** Work that a turn left behind and that outlives it is a stranger again. */
	const mine = (key: string): boolean => {
		for (let h = holder.getStore(); h; h = h.outer) if (h.key === key && !h.over) return true;
		return false;
	};

	/**
	 * Longer work that needs its turn from some point on: it calls `take` there and has the turn until
	 * it ends. One that gives up while it waits keeps its place until those before it are done.
	 */
	async function later<T>(key: string, work: (take: Take) => Promise<T>): Promise<T> {
		const held: Held = { key, over: true, outer: holder.getStore() };
		let end: (() => void) | null = null;
		let finished = false;
		const take: Take = async () => {
			if (end || mine(key)) return;
			const before = tails.get(key) ?? Promise.resolve();
			const turn = new Promise<void>((done) => (end = done));
			const tail = before.then(() => turn);
			tails.set(key, tail);
			const clear = (): void => {
				if (tails.get(key) === tail) tails.delete(key);
			};
			void tail.then(clear);
			await before;
			if (finished) return;
			held.over = false;
			// free in the very moment the work ends, for who only looks whether it is
			const done: () => void = end!;
			end = () => {
				clear();
				done();
			};
		};
		try {
			return await holder.run(held, () => work(take));
		} finally {
			held.over = true;
			finished = true;
			(end as (() => void) | null)?.();
		}
	}

	return {
		/** Whether somebody has the turn, or waits for it. */
		busy: (key: string): boolean => tails.has(key),
		mine,
		later,
		inTurn: <T>(key: string, work: () => Promise<T>): Promise<T> =>
			later(key, async (take) => {
				await take();
				return work();
			})
	};
}
