// Runs calls with the same key one after the other (calls with other keys are not held up).
// A failed call does not stop the next one.
const queues = new Map<string, Promise<unknown>>();

export function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const before = queues.get(key) ?? Promise.resolve();
	const next = before.catch(() => undefined).then(fn);
	queues.set(key, next);
	const forget = () => {
		if (queues.get(key) === next) queues.delete(key);
	};
	next.then(forget, forget);
	return next;
}
