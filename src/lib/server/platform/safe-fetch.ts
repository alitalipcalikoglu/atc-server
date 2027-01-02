// Outbound HTTP for notification targets. Every host is resolved first (names.ts) and refused when any address
// falls in a private, loopback, link-local or otherwise non-public range (SSRF); the socket then
// connects to the checked address only (no DNS rebinding), redirects are never followed, the
// response is capped. Research: docs/research/notifications.md §6.
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';
import { NameError, resolveName, type NameLane } from '#lib/server/platform/names.js';

export const blocked = new BlockList();
for (const [net, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const)
	blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
	// with an IPv4 address in the last four bytes (`::127.0.0.1`): out of use, and `::` and `::1`
	['::', 96],
	['::ffff:0:0:0', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 23],
	['2001:db8::', 32],
	['3fff::', 20],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8],
	['5f00::', 16]
] as const)
	blocked.addSubnet(net, prefix, 'ipv6');

/** Public-internet address? IPv4-mapped and NAT64 addresses are checked by their embedded IPv4. */
export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (!family) return false;
	let a = address.toLowerCase();
	if (family === 6) {
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
		if (mapped) return isPublicAddress(mapped[1]);
		const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
		if (hexMapped) {
			const [h, l] = [parseInt(hexMapped[1], 16), parseInt(hexMapped[2], 16)];
			return isPublicAddress(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`);
		}
		const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
		if (nat64) {
			const [h, l] = [parseInt(nat64[1], 16), parseInt(nat64[2], 16)];
			return isPublicAddress(`${h >> 8}.${h & 255}.${l >> 8}.${l & 255}`);
		}
		a = a.replace(/%.*$/, '');
	}
	return !blocked.check(a, family === 6 ? 'ipv6' : 'ipv4');
}

export class UnsafeTargetError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UnsafeTargetError';
	}
}

export type TargetPolicy = {
	/** Allow plain http; `private`: only to an address that is not reached through the internet. */
	allowHttp?: boolean | 'private';
	/** Allow private/LAN addresses (admin opt-in, logged). */
	allowPrivate?: boolean;
	/** Only these host suffixes (push services). */
	hostSuffixes?: string[];
};

/** How long a name may take to resolve when the caller gives no time of its own. */
export const DNS_TIMEOUT_MS = 10_000;

/** What ends a request early, and whose line its name waits in. */
export type Limits = { signal?: AbortSignal; lane?: NameLane };

/** Parses and resolves the URL within `timeoutMs`; returns the addresses the socket may connect to. */
export async function checkTarget(
	url: string,
	policy: TargetPolicy = {},
	timeoutMs = DNS_TIMEOUT_MS,
	limits: Limits = {}
): Promise<{ url: URL; addresses: string[] }> {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		throw new UnsafeTargetError('invalid URL');
	}
	if (u.protocol !== 'https:' && !(policy.allowHttp && u.protocol === 'http:'))
		throw new UnsafeTargetError('https required');
	if (u.username || u.password) throw new UnsafeTargetError('credentials in URL are not allowed');
	const host = u.hostname.replace(/^\[|\]$/g, '');
	if (
		policy.hostSuffixes &&
		!policy.hostSuffixes.some(
			(s) => host === s.replace(/^\./, '') || host.endsWith(s.startsWith('.') ? s : `.${s}`)
		)
	)
		throw new UnsafeTargetError(`host ${host} is not an allowed push service`);
	let addresses: string[];
	if (isIP(host)) addresses = [host];
	else addresses = await resolveName(host, { ms: timeoutMs, ...limits });
	if (!addresses.length) throw new NameError(`cannot resolve ${host}`, false);
	if (!policy.allowPrivate) {
		const bad = addresses.find((a) => !isPublicAddress(a));
		if (bad) throw new UnsafeTargetError(`${host} resolves to a non-public address (${bad})`);
	}
	if (
		policy.allowHttp === 'private' &&
		u.protocol === 'http:' &&
		addresses.some((a) => isPublicAddress(a))
	)
		throw new UnsafeTargetError(`https required: ${host} is a public address`);
	return { url: u, addresses };
}

type LookupCallback = (
	err: NodeJS.ErrnoException | null,
	address: string | { address: string; family: number }[],
	family?: number
) => void;

/**
 * A `dns.lookup` replacement that only ever answers with the checked addresses, in rotation. undici
 * asks with `{ all: true }` and expects the array form; the legacy `(address, family)` form is kept
 * for callers that do not.
 */
export function pinnedLookup(
	addresses: string[]
): (host: string, opts: { all?: boolean } | number | undefined, cb: LookupCallback) => void {
	let i = 0;
	return (_host, opts, cb) => {
		const address = addresses[i++ % addresses.length];
		const family = isIP(address);
		if (typeof opts === 'object' && opts?.all) cb(null, [{ address, family }]);
		else cb(null, address, family);
	};
}

/** An undici agent pinned to the addresses that passed the check. */
export function pinnedDispatcher(addresses: string[], timeoutMs: number): Dispatcher {
	return new Agent({
		connect: {
			timeout: timeoutMs,
			lookup: pinnedLookup(addresses)
		},
		connectTimeout: timeoutMs,
		headersTimeout: timeoutMs,
		bodyTimeout: timeoutMs
	});
}

export type SafeResponse = {
	status: number;
	headers: Headers;
	text: string;
	/** The body was longer than the cap and cut. */
	truncated?: boolean;
};
export const RESPONSE_CAP = 64 * 1024;

/** The JSON body. A cut answer is reported as such, not as a syntax error somewhere in the middle. */
export function jsonBody<T>(res: Pick<SafeResponse, 'text' | 'truncated'>): T {
	if (res.truncated) throw new Error('the answer is larger than expected');
	try {
		return JSON.parse(res.text) as T;
	} catch {
		throw new Error('the answer is not valid JSON');
	}
}

/** POST/GET with the SSRF checks applied; never follows redirects; body read up to RESPONSE_CAP. */
export async function safeFetch(
	url: string,
	init: {
		method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
		headers?: Record<string, string>;
		body?: string | Uint8Array<ArrayBuffer>;
		timeoutMs?: number;
		/** Body cap; the default suits notification targets, API list pages need more. */
		maxBytes?: number;
		/**
		 * A 3xx answer is never followed (its target is not checked against the policy). `refuse`
		 * (default) throws; `return` hands it back as an answer, for callers that only judge the
		 * status, such as uptime checks.
		 */
		redirects?: 'refuse' | 'return';
	} & Limits,
	policy: TargetPolicy = {}
): Promise<SafeResponse> {
	const timeoutMs = init.timeoutMs ?? 10_000;
	const cap = init.maxBytes ?? RESPONSE_CAP;
	// one time for the whole call: resolving the name spends from it, the request gets what is left
	const started = performance.now();
	const { url: u, addresses } = await checkTarget(url, policy, timeoutMs, {
		signal: init.signal,
		lane: init.lane
	});
	const left = Math.max(1, Math.round(timeoutMs - (performance.now() - started)));
	const dispatcher = pinnedDispatcher(addresses, left);
	try {
		const res = await undiciFetch(u, {
			method: init.method ?? 'POST',
			headers: { 'user-agent': 'ATC-Server', ...init.headers },
			body: init.body,
			redirect: 'manual',
			signal: init.signal
				? AbortSignal.any([init.signal, AbortSignal.timeout(left)])
				: AbortSignal.timeout(left),
			dispatcher
		});
		let text = '';
		let truncated = false;
		if (res.body) {
			const reader = (res.body as ReadableStream<Uint8Array>).getReader();
			const dec = new TextDecoder();
			let got = 0;
			for (;;) {
				const { value, done } = await reader.read();
				if (done || !value) break;
				got += value.length;
				if (got <= cap) text += dec.decode(value, { stream: true });
				else {
					await reader.cancel();
					truncated = true;
					break;
				}
			}
		}
		if (res.status >= 300 && res.status < 400 && init.redirects !== 'return')
			throw new UnsafeTargetError(`redirect to ${res.headers.get('location') ?? '?'} refused`);
		return { status: res.status, headers: res.headers as unknown as Headers, text, truncated };
	} catch (e) {
		// undici hides the socket error behind "fetch failed"; surface it so channel errors are useful.
		const cause = e instanceof Error && e.cause instanceof Error ? e.cause.message : null;
		if (cause && e instanceof Error && e.message === 'fetch failed')
			throw new Error(`fetch failed: ${cause}`, { cause: e });
		throw e;
	} finally {
		// not close(): that waits for a body still arriving, and a cancelled one never ends
		await dispatcher.destroy().catch(() => undefined);
	}
}

export type SafeStream = {
	status: number;
	/** What the answer said of its length; null: nothing. */
	size: number | null;
	body: ReadableStream<Uint8Array> | null;
	/** Ends the connection; to be called however the reading went. */
	close: () => Promise<void>;
};

/** A large answer, handed on as it comes; the same checks as `safeFetch`. `stallMs`: without a byte. */
export async function safeStream(
	url: string,
	init: { headers?: Record<string, string>; stallMs: number; signal?: AbortSignal },
	policy: TargetPolicy = {}
): Promise<SafeStream> {
	const { url: u, addresses } = await checkTarget(url, policy, DNS_TIMEOUT_MS, {
		signal: init.signal
	});
	const dispatcher = pinnedDispatcher(addresses, init.stallMs);
	const close = () => dispatcher.destroy().catch(() => undefined);
	try {
		const res = await undiciFetch(u, {
			headers: { 'user-agent': 'ATC-Server', ...init.headers },
			redirect: 'manual',
			signal: init.signal,
			dispatcher
		});
		const length = Number(res.headers.get('content-length') ?? NaN);
		return {
			status: res.status,
			size: Number.isSafeInteger(length) ? length : null,
			body: res.body as ReadableStream<Uint8Array> | null,
			close
		};
	} catch (e) {
		await close();
		throw e;
	}
}
