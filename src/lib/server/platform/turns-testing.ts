import { setTimeout as sleep } from 'node:timers/promises';
// For tests of what waits its turn. "Not yet" after a sleep of some milliseconds also held when the
// work was only slow, or was never started: this lets everything run that can run
// now, and what is left waits for something the test has to do.
export async function settledNow(): Promise<void> {
	for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
}

/** Waits until work that counts its steps has begun and takes no more of them: it waits for something. */
export async function atRest(steps: () => number): Promise<void> {
	for (let still = 0, seen = 0; still < 5;) {
		await sleep(5);
		still = steps() > 0 && steps() === seen ? still + 1 : 0;
		seen = steps();
	}
}

/** A door a test opens; work held behind it says that it got there. */
export function gate(): { shut: Promise<void>; open: () => void } {
	let open = (): void => undefined;
	const shut = new Promise<void>((r) => (open = r));
	return { shut, open: () => open() };
}

type Later = <T>(key: string, work: (take: () => Promise<void>) => Promise<T>) => Promise<T>;
/** A turn the test has until it lets go. */
export async function holdTurn(later: Later, key: string): Promise<{ free: () => Promise<void> }> {
	const [taken, end] = [gate(), gate()];
	const done = later(key, async (take) => {
		await take();
		taken.open();
		await end.shut;
	});
	await taken.shut;
	return {
		free: () => {
			end.open();
			return done;
		}
	};
}
