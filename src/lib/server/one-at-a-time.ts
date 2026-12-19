// Runs async work one call after another: a call starts only when the one before has settled
// (whatever its outcome). For steps that must not interleave, like writing Caddy's certificate
// files and loading the config that points at them.
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(work: () => Promise<T>): Promise<T> => {
		const run = tail.then(work, work);
		tail = run.catch(() => undefined);
		return run;
	};
}
