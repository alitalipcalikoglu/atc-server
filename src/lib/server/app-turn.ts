// Who may change the processes of an app now, and where its visitors are sent: the last part of a
// deploy, a start, a stop, a removal, a restore, or the look after its stand-in. One of them at a
// time for each app. What a turn does itself, a deploy inside a restore included, is part of it.
import { AsyncLocalStorage } from 'node:async_hooks';

const tails = new Map<string, Promise<void>>();
type Held = { appId: string; over: boolean; outer: Held | undefined };
const holder = new AsyncLocalStorage<Held>();

/** Work that a turn left behind and that outlives it is a stranger again. */
function mine(appId: string): boolean {
	for (let h = holder.getStore(); h; h = h.outer) if (h.appId === appId && !h.over) return true;
	return false;
}

/** Whether somebody has the processes of the app, or waits for them. */
export const appBusy = (appId: string): boolean => tails.has(appId);

/** A turn that is taken in the middle of longer work. `free` always, also when it was never taken. */
export function appTurn(appId: string): { take: () => Promise<void>; free: () => void } {
	let end: (() => void) | null = null;
	return {
		take: async () => {
			if (end || mine(appId)) return;
			const before = tails.get(appId);
			const turn = new Promise<void>((done) => {
				end = () => {
					if (tails.get(appId) === turn) tails.delete(appId);
					done();
				};
			});
			tails.set(appId, turn);
			await before;
		},
		free: () => end?.()
	};
}

/** Tests: a panel that ended in the middle of a turn has none at its next start. */
export const resetAppTurns = (): void => tails.clear();

export async function inAppTurn<T>(appId: string, work: () => Promise<T>): Promise<T> {
	const turn = appTurn(appId);
	await turn.take();
	const held: Held = { appId, over: false, outer: holder.getStore() };
	try {
		return await holder.run(held, work);
	} finally {
		held.over = true;
		turn.free();
	}
}
