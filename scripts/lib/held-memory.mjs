// What the 1 GB memory test (scripts/os-test/memory.mjs) judges, apart from where it reads it.

const of = (stat, key) => Number(new RegExp(`^${key} (\\d+)`, 'm').exec(stat)?.[1] ?? 0);

/**
 * Bytes of a cgroup's `memory.stat` that cannot be taken back. The page cache can, and so can the
 * part of the kernel's share that caches names and files (`slab_reclaimable`): a backup or a build
 * fills it, and counted, it passed for memory that kept climbing. Kernels before 5.18 have no
 * `kernel` line: its parts are added up. Network buffers are in neither and are counted too.
 */
export function held(stat) {
	const kernel = of(stat, 'kernel');
	const own = kernel
		? Math.max(0, kernel - of(stat, 'slab_reclaimable'))
		: of(stat, 'slab_unreclaimable') +
			of(stat, 'kernel_stack') +
			of(stat, 'pagetables') +
			of(stat, 'percpu');
	return of(stat, 'anon') + of(stat, 'shmem') + own + of(stat, 'sock');
}

/** The memory of its own a service holds (`anon` of its cgroup), in bytes. */
export const anonOf = (stat) => of(stat, 'anon');

/**
 * The services that hold more of their own memory at the last rest than at the first, past their
 * limit: `[name, grownMb, limitMb]` each. A total hides which one grew, and a leak outside the heap
 * of the panel or the agent stayed under the limit of the whole system.
 */
export function unitsGrown(first, last, limits) {
	return Object.entries(limits)
		.filter(([name]) => Number.isFinite(first[name]) && Number.isFinite(last[name]))
		.map(([name, limit]) => [name, last[name] - first[name], limit])
		.filter(([, grown, limit]) => grown > limit);
}
