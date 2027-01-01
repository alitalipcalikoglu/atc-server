/** How often, at most, a limiter drops keys whose window and lock are over. */
export const SWEEP_MS = 60_000;
/** Keys one limiter keeps; past it the least recently seen go first. */
export const MAX_KEYS = 10_000;

/**
 * In-memory sliding-window limiter with an optional lock once the limit is hit. It needs no timer:
 * recording a hit sweeps out expired keys (at most once a minute), and the number of keys is capped,
 * so addresses that came once and never again do not stay in memory on a server open to the
 * internet.
 *
 * Its times are of the running process, not of the clock: a clock set back by hours kept every lock
 * for as much longer.
 */
export class RateLimiter {
	private readonly hits = new Map<string, number[]>();
	private readonly locks = new Map<string, number>();
	/** Attempts let in whose outcome is not known yet. */
	private readonly pending = new Map<string, number>();
	private lastSweep = 0;

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly lockMs = 0,
		private readonly maxKeys = MAX_KEYS
	) {}

	/** Keys held now (hits and locks), for tests and the budget check. */
	get size(): number {
		return this.hits.size + this.locks.size;
	}

	/** Drops every key whose hits are all outside the window and whose lock is over. */
	sweep(now = performance.now()): void {
		this.lastSweep = now;
		for (const [key, list] of this.hits)
			if ((list[list.length - 1] ?? 0) <= now - this.windowMs) this.hits.delete(key);
		for (const [key, until] of this.locks) if (until <= now) this.locks.delete(key);
	}

	/** Map order is insertion order: deleting before setting keeps the oldest-seen key first. */
	private static cap<V>(map: Map<string, V>, max: number): void {
		for (const key of map.keys()) {
			if (map.size <= max) return;
			map.delete(key);
		}
	}

	private prune(key: string, now: number): number[] {
		const list = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
		if (list.length > 0) this.hits.set(key, list);
		else this.hits.delete(key);
		return list;
	}

	/** Seconds the key stays blocked, or 0 when it may try. */
	blockedFor(key: string, now = performance.now()): number {
		const until = this.locks.get(key);
		if (until !== undefined) {
			if (until > now) return Math.ceil((until - now) / 1000);
			this.locks.delete(key);
		}
		if (this.lockMs === 0 && this.prune(key, now).length >= this.limit) {
			const oldest = this.prune(key, now)[0] ?? now;
			return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
		}
		return 0;
	}

	/** Record a failure; locks the key when the limit is reached. */
	fail(key: string, now = performance.now()): void {
		if (now - this.lastSweep >= SWEEP_MS) this.sweep(now);
		const list = this.prune(key, now);
		list.push(now);
		this.hits.delete(key);
		this.hits.set(key, list);
		if (this.lockMs > 0 && list.length >= this.limit) {
			this.locks.delete(key);
			this.locks.set(key, now + this.lockMs);
			this.hits.delete(key);
		}
		RateLimiter.cap(this.hits, this.maxKeys);
		RateLimiter.cap(this.locks, this.maxKeys);
	}

	/**
	 * Lets one attempt in whose check takes a while (a password hash in line), or null when the key is
	 * locked or as many are under way as may still fail. The caller records a failure with `fail`,
	 * then calls the returned function, which gives the place back. Before: attempts sent at once all
	 * passed the look at the lock before the first of them had failed.
	 */
	reserve(key: string, now = performance.now()): (() => void) | null {
		if (this.blockedFor(key, now) > 0) return null;
		const under = this.pending.get(key) ?? 0;
		if (this.prune(key, now).length + under >= this.limit) return null;
		this.pending.set(key, under + 1);
		let done = false;
		return () => {
			if (done) return;
			done = true;
			const left = this.pending.get(key)! - 1;
			if (left > 0) this.pending.set(key, left);
			else this.pending.delete(key);
		};
	}

	reset(key: string): void {
		this.hits.delete(key);
		this.locks.delete(key);
	}

	clear(): void {
		this.hits.clear();
		this.locks.clear();
	}
}

const MIN = 60_000;
export const loginByIp = new RateLimiter(10, 15 * MIN, 15 * MIN);
export const loginByUsername = new RateLimiter(5, 15 * MIN, 15 * MIN);
export const secondFactorBySession = new RateLimiter(5, 5 * MIN);
/** Links of an invitation that open nothing. */
export const inviteByIp = new RateLimiter(10, 15 * MIN);
export const setupTokenByIp = new RateLimiter(5, 15 * MIN);
/** Wrong or missing API tokens from one address. */
export const apiFailByIp = new RateLimiter(20, 15 * MIN, 15 * MIN);
/** Requests of one API key: every request counts. */
export const apiByKey = new RateLimiter(120, MIN);
/** Wrong passwords of one address at one site (site-password.ts). */
export const SITE_PASSWORD_TRIES = 10;
export const sitePasswordByAddress = new RateLimiter(SITE_PASSWORD_TRIES, 15 * MIN, 15 * MIN);

/** A place in each of the limiters, given back together; null when one of them has none. */
export function reserveAll(pairs: readonly (() => (() => void) | null)[]): (() => void) | null {
	const held: (() => void)[] = [];
	const release = () => held.forEach((free) => free());
	for (const reserve of pairs) {
		const free = reserve();
		if (!free) {
			release();
			return null;
		}
		held.push(free);
	}
	return release;
}

/** Longest remaining block over several limiter/key pairs. */
export function longestBlock(pairs: [RateLimiter, string][], now = performance.now()): number {
	return Math.max(0, ...pairs.map(([l, k]) => l.blockedFor(k, now)));
}
