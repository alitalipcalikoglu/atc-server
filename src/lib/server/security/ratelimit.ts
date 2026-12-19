/** In-memory sliding-window limiter with an optional lock once the limit is hit. */
export class RateLimiter {
	private readonly hits = new Map<string, number[]>();
	private readonly locks = new Map<string, number>();

	constructor(
		private readonly limit: number,
		private readonly windowMs: number,
		private readonly lockMs = 0
	) {}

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
		const list = this.prune(key, now);
		list.push(now);
		this.hits.set(key, list);
		if (this.lockMs > 0 && list.length >= this.limit) {
			this.locks.set(key, now + this.lockMs);
			this.hits.delete(key);
		}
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
export const setupTokenByIp = new RateLimiter(5, 15 * MIN);
/** Wrong or missing API tokens from one address. */
export const apiFailByIp = new RateLimiter(20, 15 * MIN, 15 * MIN);
/** Requests of one API key: every request counts. */
export const apiByKey = new RateLimiter(120, MIN);

/** Longest remaining block over several limiter/key pairs. */
export function longestBlock(pairs: [RateLimiter, string][], now = Date.now()): number {
	return Math.max(0, ...pairs.map(([l, k]) => l.blockedFor(k, now)));
}
