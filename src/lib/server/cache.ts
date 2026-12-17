// One memory cache for the expensive reads behind the pages (restic stats, apt list, security
// findings, dependency versions…). Every entry has a TTL and belongs to refresh scopes
// (src/lib/refresh.ts): a card's RefreshButton busts its scope through POST /api/refresh before
// it reloads the page data, so "Yenile" always shows the current state, and the jobs that change
// the underlying data bust the entries they stale. Values are keyed by the loader's arguments.
import type { RefreshScope } from '#lib/refresh.js';

export type CacheEntry<T> = { at: number; value: T };

// the scope index needs no generics: only `scopes`, `name` and `invalidate()` of each cache
type Registered = Pick<Cached<unknown, unknown[]>, 'name' | 'scopes' | 'invalidate'>;
const registry = new Set<Registered>();

export class Cached<T, A extends unknown[] = []> {
	private entries = new Map<string, CacheEntry<T>>();
	private pending = new Map<string, Promise<T>>();

	constructor(
		readonly name: string,
		readonly scopes: readonly RefreshScope[],
		readonly ttlMs: number,
		private readonly loader: (...args: A) => Promise<T>
	) {
		registry.add(this);
	}

	/** The fresh cached value for `args`, else one load shared by concurrent callers. */
	get(...args: A): Promise<T> {
		return this.fetch(false, args);
	}

	/** Loads again whatever is cached. */
	refresh(...args: A): Promise<T> {
		return this.fetch(true, args);
	}

	/** The cached value and its age for `args`, fresh or not; null when nothing is cached. */
	peek(...args: A): CacheEntry<T> | null {
		return this.entries.get(keyOf(args)) ?? null;
	}

	/**
	 * The value when it is there within `ms`, else null while it keeps loading for the next request:
	 * a page never waits for a slow source.
	 */
	async within(ms: number, ...args: A): Promise<{ value: T; at: number } | null> {
		let timer: NodeJS.Timeout | undefined;
		const late = new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)));
		try {
			const value = await Promise.race([this.get(...args).then((v) => ({ v })), late]);
			return value && { value: value.v, at: this.peek(...args)?.at ?? Date.now() };
		} finally {
			clearTimeout(timer);
		}
	}

	set(value: T, ...args: A): void {
		this.entries.set(keyOf(args), { at: Date.now(), value });
	}

	/** A load under way may have read the old state: it still answers its callers, but is not kept. */
	invalidate(): void {
		this.entries.clear();
		this.pending.clear();
	}

	private fetch(force: boolean, args: A): Promise<T> {
		const key = keyOf(args);
		const hit = this.entries.get(key);
		if (!force && hit && Date.now() - hit.at < this.ttlMs) return Promise.resolve(hit.value);
		const running = this.pending.get(key);
		if (running) return running;
		const load: Promise<T> = this.loader(...args)
			.then((value) => {
				if (this.pending.get(key) === load) this.entries.set(key, { at: Date.now(), value });
				return value;
			})
			.finally(() => {
				if (this.pending.get(key) === load) this.pending.delete(key);
			});
		this.pending.set(key, load);
		return load;
	}
}

const keyOf = (args: unknown[]): string => (args.length ? JSON.stringify(args) : '');

/** Drops every cache of `scope`; returns their names (for the audit line and the tests). */
export function bustScope(scope: RefreshScope): string[] {
	const names: string[] = [];
	for (const c of registry) {
		if (!c.scopes.includes(scope)) continue;
		c.invalidate();
		names.push(c.name);
	}
	return names;
}

/** Test helper: every cache empty, as after a restart. */
export function resetCaches(): void {
	for (const c of registry) c.invalidate();
}
