/** How often, at most, a limiter drops keys whose window and lock are over. */
export const SWEEP_MS = 60_000;
/** Keys one limiter keeps; past it the least recently seen go first. */
export const MAX_KEYS = 10_000;

/**
 * In-memory sliding-window limiter with an optional lock once the limit is hit. It needs no timer:
 * recording a hit sweeps out expired keys (at most once a minute), and the number of keys is capped,
 * so addresses that came once and never again do not stay in memory on a server open to the
 * internet.
 */
export class RateLimiter {
	private readonly hits = new Map<string, number[]>();
	private readonly locks = new Map<string, number>();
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
	sweep(now = Date.now()): void {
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
	blockedFor(key: string, now = Date.now()): number {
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
	fail(key: string, now = Date.now()): void {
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
/**
 * Wrong codes of one account at sign-in over a day. Five every five minutes for ever is some 1400
 * guesses a day at a six-digit code for somebody who has the password; this stops at twenty and
 * waits twelve hours. A right code clears it.
 */
export const secondFactorByDay = new RateLimiter(20, 24 * 60 * MIN, 12 * 60 * MIN);
export const setupTokenByIp = new RateLimiter(5, 15 * MIN);
/** Wrong or missing API tokens from one address. */
export const apiFailByIp = new RateLimiter(20, 15 * MIN, 15 * MIN);
/** Requests of one API key: every request counts. */
export const apiByKey = new RateLimiter(120, MIN);

/** Longest remaining block over several limiter/key pairs. */
export function longestBlock(pairs: [RateLimiter, string][], now = Date.now()): number {
	return Math.max(0, ...pairs.map(([l, k]) => l.blockedFor(k, now)));
}
