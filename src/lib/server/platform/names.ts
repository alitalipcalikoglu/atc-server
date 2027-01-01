// Resolving host names for the panel's own requests (uptime checks, notifications, updates). A
// query goes straight to the server's name servers and can be cancelled: one that gets no answer
// holds neither a thread nor a place in the line once its caller gave up. /etc/hosts is honoured
// first. Names only the system knows (no dot, `.local`) go through the system resolver, which
// cannot be cancelled and so keeps a small line of its own.
// "The name does not exist" and "no name server answered" are told apart: the first says something
// about the name, the second about this server's DNS.
import { youngerThan } from '#lib/shared/age.js';
import { lookup, Resolver } from 'node:dns/promises';
import { readFile, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

/** The name does not resolve. `unanswered`: no name server gave an answer about it. */
export class NameError extends Error {
	readonly unanswered: boolean;
	constructor(message: string, unanswered: boolean) {
		super(message);
		this.name = 'NameError';
		this.unanswered = unanswered;
	}
}

/**
 * Who asks. Each has a line of its own, so hundreds of checks of names that do not answer cannot
 * hold back the notification about them.
 */
export type NameLane = 'checks' | 'panel';
type Line = { running: number; max: number; waitingMax: number; queue: (() => void)[] };
const line = (max: number, waitingMax: number): Line => ({
	running: 0,
	max,
	waitingMax,
	queue: []
});
/** The system resolver: a libuv thread per lookup, shared with file and crypto work. */
export const MAX_SYSTEM_LOOKUPS = 2;
const lines: Record<NameLane | 'system', Line> = {
	checks: line(48, 512),
	panel: line(16, 256),
	system: line(MAX_SYSTEM_LOOKUPS, 64)
};

/** Queries running and waiting per line (for tests and self monitoring). */
export const nameLoad = (): Record<NameLane | 'system', { running: number; waiting: number }> => ({
	checks: { running: lines.checks.running, waiting: lines.checks.queue.length },
	panel: { running: lines.panel.running, waiting: lines.panel.queue.length },
	system: { running: lines.system.running, waiting: lines.system.queue.length }
});

async function inLine<T>(l: Line, host: string, signal: AbortSignal, run: () => Promise<T>) {
	if (l.running >= l.max) {
		if (l.queue.length >= l.waitingMax)
			throw new NameError(`too many names are being resolved; ${host} was not looked up`, true);
		await new Promise<void>((go, drop) => {
			const turn = () => {
				signal.removeEventListener('abort', gone);
				go();
			};
			// a caller that gave up leaves the line at once
			const gone = () => {
				l.queue.splice(l.queue.indexOf(turn), 1);
				drop(new NameError(`resolving ${host} was given up`, true));
			};
			l.queue.push(turn);
			signal.addEventListener('abort', gone, { once: true });
		});
	} else l.running++;
	try {
		return await run();
	} finally {
		const next = l.queue.shift();
		if (next) next();
		else l.running--;
	}
}

// ---- /etc/hosts ----------------------------------------------------------------------------------
const HOSTS = '/etc/hosts';
let hosts: { stamp: string; names: Map<string, string[]> } = { stamp: '', names: new Map() };

export function parseHosts(text: string): Map<string, string[]> {
	const names = new Map<string, string[]>();
	for (const raw of text.split('\n')) {
		const [address, ...aliases] = raw.replace(/#.*/, '').trim().split(/\s+/);
		if (!address) continue;
		for (const a of aliases) {
			const name = a.toLowerCase();
			names.set(name, [...(names.get(name) ?? []), address]);
		}
	}
	return names;
}

async function fromHosts(host: string): Promise<string[]> {
	try {
		const s = await stat(HOSTS);
		const stamp = `${s.mtimeMs}:${s.size}`;
		if (stamp !== hosts.stamp) hosts = { stamp, names: parseHosts(await readFile(HOSTS, 'utf8')) };
	} catch {
		return [];
	}
	return hosts.names.get(host) ?? [];
}

// ---- queries -------------------------------------------------------------------------------------
/** A name server's answer that there is no such name or no such address, as opposed to no answer. */
const ANSWERED = new Set(['ENOTFOUND', 'ENODATA']);
const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException | null)?.code ?? '';
/** An IPv6 answer may lag behind the IPv4 one by this much before it is left out. */
const IPV6_LAG_MS = 500;

/** The server reaches the world over IPv6 only. */
const onlyIpv6 = (): boolean => {
	const outside = Object.values(networkInterfaces())
		.flat()
		.filter((i) => i && !i.internal && !i.address.startsWith('fe80:'));
	return outside.length > 0 && outside.every((i) => i!.family === 'IPv6');
};

async function query(host: string, signal: AbortSignal): Promise<string[]> {
	// made per name: it reads the server's current name servers and its cancel touches no other
	const resolver = new Resolver({ timeout: 2500, tries: 3 });
	const cancel = () => resolver.cancel();
	signal.addEventListener('abort', cancel, { once: true });
	const ask = (run: Promise<string[]>) =>
		run.then(
			(addresses) => ({ addresses, code: '' }),
			(e: unknown) => ({ addresses: [] as string[], code: codeOf(e) })
		);
	try {
		const six = ask(resolver.resolve6(host));
		const four = await ask(resolver.resolve4(host));
		let timer: NodeJS.Timeout | undefined;
		const v6 = four.addresses.length
			? await Promise.race([
					six,
					new Promise<Awaited<typeof six>>((done) => {
						timer = setTimeout(() => done({ addresses: [], code: 'late' }), IPV6_LAG_MS);
					})
				])
			: await six;
		clearTimeout(timer);
		const found = onlyIpv6()
			? [...v6.addresses, ...four.addresses]
			: [...four.addresses, ...v6.addresses];
		if (found.length) return found;
		// one clear "no such name" is an answer, whatever became of the other question
		const answered =
			four.code === 'ENOTFOUND' ||
			v6.code === 'ENOTFOUND' ||
			(ANSWERED.has(four.code) && ANSWERED.has(v6.code));
		throw answered
			? new NameError(`cannot resolve ${host}`, false)
			: new NameError(`no name server answered for ${host}`, true);
	} finally {
		signal.removeEventListener('abort', cancel);
		cancel();
	}
}

async function systemLookup(host: string): Promise<string[]> {
	try {
		return (await lookup(host, { all: true })).map((r) => r.address);
	} catch (e) {
		throw new NameError(`cannot resolve ${host}`, codeOf(e) === 'EAI_AGAIN');
	}
}

type Shared = { promise: Promise<string[]>; waiters: number; stop: AbortController };
const shared = new Map<string, Shared>();

/** One query per name and line, however many wait for it; cancelled once nobody does. */
function share(host: string, lane: NameLane): Shared {
	const key = `${lane} ${host}`;
	const known = shared.get(key);
	if (known && !known.stop.signal.aborted) return known;
	const stop = new AbortController();
	const system = !host.includes('.') || host.endsWith('.local');
	const promise = (async () => {
		const listed = await fromHosts(host);
		if (listed.length) return listed;
		return system
			? inLine(lines.system, host, stop.signal, () => systemLookup(host))
			: inLine(lines[lane], host, stop.signal, () => query(host, stop.signal));
	})().finally(() => {
		if (shared.get(key) === entry) shared.delete(key);
	});
	const entry: Shared = { promise, waiters: 0, stop };
	// a caller that gave up does not see the rejection; nobody may be left to catch it
	promise.catch(() => undefined);
	shared.set(key, entry);
	return entry;
}

/**
 * The addresses of `host`, or a NameError once `ms` passed or `signal` said stop: a name server
 * that does not answer cannot hold a check or a notification past its own time.
 */
export async function resolveName(
	host: string,
	{ ms, signal, lane = 'panel' }: { ms: number; signal?: AbortSignal; lane?: NameLane }
): Promise<string[]> {
	const entry = share(host.toLowerCase().replace(/\.$/, ''), lane);
	entry.waiters++;
	const late = AbortSignal.timeout(ms);
	const end = signal ? AbortSignal.any([late, signal]) : late;
	let gone: () => void = () => undefined;
	try {
		return await Promise.race([
			entry.promise,
			new Promise<never>((_, fail) => {
				gone = () =>
					fail(
						new NameError(
							late.aborted
								? `resolving ${host} took longer than ${ms} ms`
								: `resolving ${host} was given up`,
							true
						)
					);
				if (end.aborted) gone();
				else end.addEventListener('abort', gone, { once: true });
			})
		]);
	} finally {
		end.removeEventListener('abort', gone);
		if (--entry.waiters === 0) entry.stop.abort();
	}
}

// ---- the records of a name ------------------------------------------------------------------------
export type PublicRecord = { type: string; content: string; priority?: number };
const RECORDS_MS = 4_000;

export type RecordType = 'A' | 'AAAA' | 'TXT' | 'MX';
const recordsOf = (r: Resolver, type: RecordType, name: string): Promise<PublicRecord[]> => {
	const plain = (l: string[]) => l.map((content) => ({ type, content }));
	if (type === 'TXT')
		return r.resolveTxt(name).then((l) => plain(l.map((pieces) => pieces.join(''))));
	if (type === 'MX')
		return r
			.resolveMx(name)
			.then((l) => l.map((x) => ({ type, content: x.exchange, priority: x.priority })));
	return (type === 'A' ? r.resolve4(name) : r.resolve6(name)).then(plain);
};

/**
 * What public DNS says of a name (an alias alone, if it is one); throws when a question got no
 * answer. Only the types that matter are asked: some name servers fail on the others.
 */
export function resolveRecords(
	name: string,
	types: readonly RecordType[]
): Promise<PublicRecord[]> {
	const signal = AbortSignal.timeout(RECORDS_MS);
	return inLine(lines.panel, name, signal, async () => {
		const resolver = new Resolver({ timeout: 1500, tries: 2 });
		const cancel = () => resolver.cancel();
		signal.addEventListener('abort', cancel, { once: true });
		const none = (e: unknown): PublicRecord[] => {
			if (ANSWERED.has(codeOf(e))) return [];
			throw new NameError(`no name server answered for ${name}`, true);
		};
		try {
			const [alias, ...rest] = await Promise.all([
				resolver
					.resolveCname(name)
					.then((l) => l.map((content) => ({ type: 'CNAME', content })))
					.catch(none),
				...types.map((t) => recordsOf(resolver, t, name).catch(none))
			]);
			return alias.length ? alias : rest.flat();
		} finally {
			signal.removeEventListener('abort', cancel);
			cancel();
		}
	});
}

/** The names an address leads back to; none is an answer, silence is an error. */
export function reverseNames(ip: string): Promise<string[]> {
	const signal = AbortSignal.timeout(RECORDS_MS);
	return inLine(lines.panel, ip, signal, async () => {
		const resolver = new Resolver({ timeout: 1500, tries: 2 });
		const cancel = () => resolver.cancel();
		signal.addEventListener('abort', cancel, { once: true });
		try {
			return await resolver.reverse(ip);
		} catch (e) {
			if (ANSWERED.has(codeOf(e))) return [];
			throw new NameError(`no name server answered for ${ip}`, true);
		} finally {
			signal.removeEventListener('abort', cancel);
			cancel();
		}
	});
}

// ---- does this server's DNS work? ----------------------------------------------------------------
/** Names that exist as long as there is an internet; any answer about one, "no" too, is enough. */
const KNOWN_NAMES = ['example.com', 'one.one.one.one'];
const CONTROL_MS = 4_000;
/** Many checks fail in the same moment: they share one answer. */
const CONTROL_KEEP_MS = 15_000;
let control: { at: number; works: Promise<boolean> } | null = null;

/** Whether a name server answers at all, so a name that got no answer can be judged. */
export function resolverWorks(now = Date.now()): Promise<boolean> {
	if (control && youngerThan(control.at, CONTROL_KEEP_MS, now)) return control.works;
	const works = Promise.all(
		KNOWN_NAMES.map((n) =>
			resolveName(n, { ms: CONTROL_MS }).then(
				() => true,
				(e: unknown) => e instanceof NameError && !e.unanswered
			)
		)
	).then((r) => r.some(Boolean));
	control = { at: now, works };
	return works;
}
export const forgetResolverState = (): void => void (control = null);
