// Who may change the processes of an app now, and where its visitors are sent: the last part of a
// deploy, a restart, or the look after its stand-in. One of them at a time for each app.
const tails = new Map<string, Promise<void>>();

/** Whether somebody has the processes of the app, or waits for them. */
export const appBusy = (appId: string): boolean => tails.has(appId);

/** A turn that is taken in the middle of longer work. `free` always, also when it was never taken. */
export function appTurn(appId: string): { take: () => Promise<void>; free: () => void } {
	let end: (() => void) | null = null;
	return {
		take: async () => {
			if (end) return;
			const before = tails.get(appId);
			const mine = new Promise<void>((done) => {
				end = () => {
					if (tails.get(appId) === mine) tails.delete(appId);
					done();
				};
			});
			tails.set(appId, mine);
			await before;
		},
		free: () => end?.()
	};
}

/** Never inside another turn of the same app: it would wait for itself. */
export async function inAppTurn<T>(appId: string, work: () => Promise<T>): Promise<T> {
	const turn = appTurn(appId);
	await turn.take();
	try {
		return await work();
	} finally {
		turn.free();
	}
}
