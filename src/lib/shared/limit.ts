// Bounded concurrency for work over many items (container stats, file stats, checks): at most
// `limit` run at once, the next starts as soon as one ends, results keep the input order. Used by
// the panel and the agent alike, so heavy fan-outs never grow with the number of items.
export async function mapLimit<T, R>(
	items: readonly T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const out = new Array<R>(items.length);
	// one iterator shared by the workers: each takes the next item when it is free
	const queue = items.entries();
	const worker = async (): Promise<void> => {
		for (const [i, item] of queue) out[i] = await fn(item, i);
	};
	await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
	return out;
}
