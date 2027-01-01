// One memory cache for the expensive reads behind the pages (restic stats, apt list, security
// findings, dependency versions…). Every entry has a TTL and belongs to refresh scopes
// (src/lib/refresh.ts): a card's RefreshButton busts its scope through POST /api/refresh before
// it reloads the page data, so "Yenile" always shows the current state, and the jobs that change
// the underlying data bust the entries they stale. Values are keyed by the loader's arguments.
import { youngerThan } from '#lib/shared/age.js';
import { noteCache } from '#lib/server/platform/self-stats.js';
import { detached } from '#lib/server/platform/page-read.js';
import type { RefreshScope } from '#lib/refresh.js';
import * as m from '#lib/paraglide/messages.js';
import { BusyError } from '#lib/server/platform/busy.js';

export type CacheEntry<T> = { at: number; value: T; bytes?: number };

// the scope index needs no generics: only `scopes`, `name` and `invalidate()` of each cache
type Registered = Pick<Cached<unknown, unknown[]>, 'name' | 'scopes' | 'invalidate' | 'sweep'>;
const registry = new Set<Registered>();
const DEFAULT_MAX_ENTRIES = 50;
/**
 * Loads under way at once, per cache and for all caches together. Finished values are capped by
 * maxEntries; without this, a burst of requests with different arguments (directory listings,
 * stats for many ids) started as many loads, each holding its sockets and memory until it ended.
 */
export const MAX_LOADS_PER_CACHE = 8;
export const MAX_LOADS = 64;
let loadsTotal = 0;

/** Too many loads are under way: the request is refused rather than adding one more. */
export class CacheBusyError extends BusyError {
	constructor(readonly cache: string) {
		super(m.cache_busy());
	}
}

/** Loads under way in every cache (the resource budget, tests). */
export const cacheLoads = (): number => loadsTotal;

// every minute the expired entries of every cache go, so memory follows what is in use
setInterval(() => {
	for (const c of registry) c.sweep();
}, 60_000).unref();

export class Cached<T, A extends unknown[] = []> {
	private entries = new Map<string, CacheEntry<T>>();
	private pending = new Map<string, Promise<T>>();
	/** Loads still running, those an invalidate() let go of included. */
	private loads = 0;

	constructor(
		readonly name: string,
		readonly scopes: readonly RefreshScope[],
		readonly ttlMs: number,
		private readonly loader: (...args: A) => Promise<T>,
		/** Most argument sets kept; the least recently used goes first (directory listings…). */
		readonly maxEntries = DEFAULT_MAX_ENTRIES,
		/** For big values: what one takes and what all kept may take; the newest is kept always. */
		private readonly budget?: {
			bytesOf: (value: T) => number;
			max: number;
			/** The cache let go of it. */
			dropped?: (value: T) => void;
		}
	) {
		registry.add(this);
	}

	/** Entries kept now (tests, the resource budget). */
	get size(): number {
		return this.entries.size;
	}

	/**
	 * Drops what is past its use: an entry older than twice its TTL is not served and not peeked
	 * at any more (a stale one is still shown for one more TTL while its reload runs).
	 */
	sweep(now = Date.now()): void {
		for (const [key, e] of this.entries)
			if (!youngerThan(e.at, 2 * this.ttlMs, now)) this.drop(key);
	}

	private drop(key: string): void {
		const e = this.entries.get(key);
		if (e && this.entries.delete(key)) this.budget?.dropped?.(e.value);
	}

	/** Drops the entry used longest ago; false when there is none. */
	dropOldest(): boolean {
		const oldest = this.entries.keys().next().value;
		if (oldest === undefined) return false;
		this.drop(oldest);
		return true;
	}

	/** Stores `value` as the newest entry, dropping the least recently used beyond the limit. */
	private keep(key: string, value: T): void {
		if (this.entries.get(key)?.value !== value) this.drop(key);
		this.entries.delete(key);
		this.entries.set(key, { at: Date.now(), value, bytes: this.budget?.bytesOf(value) });
		const over = () =>
			this.entries.size > this.maxEntries ||
			(this.budget !== undefined &&
				this.entries.size > 1 &&
				[...this.entries.values()].reduce((sum, e) => sum + (e.bytes ?? 0), 0) > this.budget.max);
		while (over()) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.drop(oldest);
		}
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
			const value = await Promise.race([
				this.get(...args).then(
					(v) => ({ v }),
					// too busy to start one now: like a slow source, the page goes on without it
					(e: unknown) => {
						if (e instanceof CacheBusyError) return null;
						throw e;
					}
				),
				late
			]);
			return value && { value: value.v, at: this.peek(...args)?.at ?? Date.now() };
		} finally {
			clearTimeout(timer);
		}
	}

	set(value: T, ...args: A): void {
		this.keep(keyOf(args), value);
	}

	/** A load under way may have read the old state: it still answers its callers, but is not kept. */
	invalidate(): void {
		for (const key of [...this.entries.keys()]) this.drop(key);
		this.pending.clear();
	}

	private fetch(force: boolean, args: A): Promise<T> {
		const key = keyOf(args);
		const hit = this.entries.get(key);
		if (!force && hit && youngerThan(hit.at, this.ttlMs)) {
			noteCache(true);
			// used again: it is the newest for the LRU order
			this.entries.delete(key);
			this.entries.set(key, hit);
			return Promise.resolve(hit.value);
		}
		const running = this.pending.get(key);
		// joining a load under way is a hit too: the source is asked once
		noteCache(!force && running !== undefined);
		if (running) return running;
		if (this.loads >= MAX_LOADS_PER_CACHE || loadsTotal >= MAX_LOADS)
			return Promise.reject(new CacheBusyError(this.name));
		this.loads++;
		loadsTotal++;
		// one load answers every caller (and `within` keeps it going for the next request): it
		// belongs to no single request, so a request that is given up does not cancel it
		const load: Promise<T> = detached(() => this.loader(...args))
			.then((value) => {
				if (this.pending.get(key) === load) this.keep(key, value);
				else this.budget?.dropped?.(value);
				return value;
			})
			.finally(() => {
				this.loads--;
				loadsTotal--;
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

/**
 * Keeps a plain map that is filled by what users ask for (a repository, an image name) from growing
 * for ever: past `max` the entries set longest ago go. Before: such maps had a time limit on reading
 * and none on their size. With `ttlMs`, entries set longer ago than that go too: they were not served
 * any more and stayed until 200 newer ones had come.
 */
export function keepNewest<K, V>(
	map: Map<K, V>,
	max: number,
	ttlMs?: number,
	now = Date.now()
): void {
	if (ttlMs !== undefined)
		for (const [key, value] of map) {
			const at = (value as { at?: unknown } | null)?.at;
			if (typeof at === 'number' && !youngerThan(at, ttlMs, now)) map.delete(key);
		}
	for (const key of map.keys()) {
		if (map.size <= max) return;
		map.delete(key);
	}
}
