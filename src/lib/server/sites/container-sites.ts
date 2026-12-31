// Sites bound to a Docker container. The site remembers the container by name and the port inside it;
// its address is asked from the engine, because Docker hands out a new one whenever the container is
// recreated. `site.upstream` holds the address found last: it is null while the container is not
// running, so that an address given to another container meanwhile is never served under this domain.
import { fake } from '#lib/server/fake.js';
import http from 'node:http';
import https from 'node:https';
import { TLSSocket } from 'node:tls';
import { serverAddresses } from '#lib/server/host/server-identity.js';
import { NameError, resolveName } from '#lib/server/platform/names.js';
import { eq } from 'drizzle-orm';
import { containerRef, webPorts, type LinkedSite, type SiteTarget } from '#lib/docker.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import { listContainers, shownContainers } from '#lib/server/docker/docker.js';
import { log } from '#lib/server/log.js';
import { streamOp } from '#lib/server/agent/stream.js';
import { applyCaddy } from '#lib/server/caddy/load.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { PANEL_TARGET, SiteError } from '#lib/server/sites/sites.js';
import { leadsToPanel, thisPanel } from '#lib/server/caddy/panel-target.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { siteUrl } from '#lib/sites.js';

const running = (c: DockerContainer) => c.state === 'running' || c.state === 'paused';

/** Null for a container that cannot show a site: a database of the panel or only database ports. */
export function siteTarget(c: DockerContainer): SiteTarget | null {
	if (c.managed && c.labels['atc.kind'] !== 'container') return null;
	const ports = webPorts(c.ports);
	return ports && { ref: containerRef(c), name: c.name, ports };
}

/** One target per container name or service (a scaled service is one target). */
export function siteTargets(containers: readonly DockerContainer[]): SiteTarget[] {
	const out = new Map<string, SiteTarget>();
	for (const c of containers) {
		const t = siteTarget(c);
		if (t && (!out.has(t.ref) || running(c))) out.set(t.ref, t);
	}
	return [...out.values()].sort((a, b) => a.ref.localeCompare(b.ref));
}

/** The targets the site forms offer; none without a running Docker. */
export const containerTargets = (): Promise<SiteTarget[]> =>
	shownContainers().then(siteTargets, () => []);

/** The better of several copies of a service has the lower number. */
const standing = (c: DockerContainer): number =>
	c.state === 'paused'
		? 3
		: c.status.includes('(unhealthy)')
			? 2
			: c.status.includes('(health: starting)')
				? 1
				: 0;

/**
 * Where the container answers right now, or null. Of a service with several copies a healthy one is
 * taken, a paused or unhealthy one only when there is no other. A port published on the server comes
 * first: it works with every network driver and stays the same when the container is recreated.
 */
export function containerAddress(
	ref: string,
	port: number,
	containers: readonly DockerContainer[]
): string | null {
	const c = containers
		.filter((x) => containerRef(x) === ref && running(x))
		.sort((a, b) => standing(a) - standing(b) || a.name.localeCompare(b.name))[0];
	if (!c) return null;
	if (c.hostNetwork) return `127.0.0.1:${port}`;
	const published = c.ports.find(
		(p) =>
			p.container === port &&
			p.proto === 'tcp' &&
			p.host !== null &&
			(p.ip === null || p.ip === '127.0.0.1' || p.ip === '0.0.0.0')
	);
	if (published) return `127.0.0.1:${published.host}`;
	return c.addresses[0] ? `${c.addresses[0]}:${port}` : null;
}

export function linkedSite(r: SiteRow): LinkedSite {
	const domains = parseDomains(r);
	return {
		id: r.id,
		name: r.name,
		domains,
		enabled: r.enabled,
		url: siteUrl({ domains, tls: r.tls, enabled: r.enabled })
	};
}

/** Sites that lead to this container, also those set up by hand as a proxy to its published port. */
export function linkedSites(c: DockerContainer, rows: readonly SiteRow[]): LinkedSite[] {
	const ref = containerRef(c);
	const published = new Set(
		c.ports.flatMap((p) => (p.host ? [`127.0.0.1:${p.host}`, `localhost:${p.host}`] : []))
	);
	return rows
		.filter(
			(r) =>
				(r.kind === 'container' && r.container === ref) ||
				(r.kind === 'proxy' && r.upstream !== null && published.has(r.upstream))
		)
		.map(linkedSite);
}

type Place = { ref: string; port: number };
/** By the site: where its app's page will be, and the containers it had when that began. */
const moving = new Map<string, { to: Place; old: ReadonlySet<string> }>();

/**
 * While a new version of an app moves its page: once the containers of before are gone, its sites
 * lead to the new place as soon as there is one. They answered 503 from then until the new version
 * had settled. `null`: that is over, and what the rows say counts again.
 */
export async function pageMoves(
	sites: readonly string[],
	to: Place | null,
	db: Db = getDb()
): Promise<void> {
	if (!to) return sites.forEach((id) => moving.delete(id));
	// (no more than a shorter gap for visitors: the update does not hang on it)
	const now = await listContainers(true, false).catch(() => null);
	for (const r of now ? listSites(db) : [])
		if (sites.includes(r.id) && r.container)
			moving.set(r.id, {
				to,
				old: new Set(now!.filter((c) => containerRef(c) === r.container).map((c) => c.id))
			});
}

/** Where a site of a container leads right now, or null. */
function siteAddress(
	r: Pick<SiteRow, 'id'>,
	at: Place,
	containers: readonly DockerContainer[]
): string | null {
	const move = moving.get(r.id);
	if (!move) return containerAddress(at.ref, at.port, containers);
	const old = containerAddress(
		at.ref,
		at.port,
		containers.filter((c) => move.old.has(c.id))
	);
	if (old) return old;
	const address = containerAddress(move.to.ref, move.to.port, containers);
	return address && !leadsToPanel(address, thisPanel()) ? address : null;
}

/** Writes the current addresses into the rows; true when one changed. */
export function refreshAddresses(
	containers: readonly DockerContainer[],
	db: Db = getDb()
): boolean {
	let changed = false;
	for (const r of listSites(db)) {
		if (r.kind !== 'container' || !r.container || !r.containerPort) continue;
		const upstream = siteAddress(r, { ref: r.container, port: r.containerPort }, containers);
		if (upstream === r.upstream) continue;
		db.update(site).set({ upstream }).where(eq(site.id, r.id)).run();
		changed = true;
	}
	return changed;
}

/**
 * The container a form names must exist and be able to show a site (`known`: one that was chosen
 * before may be gone for now), and its port must not be the panel's own: a container on the
 * server's network answers at 127.0.0.1 (see panel-target.ts).
 */
export async function checkContainer(
	ref: string | undefined,
	port: number | undefined,
	known = false
): Promise<void> {
	const containers = await listContainers(true).catch((err: unknown) => {
		if (known) return [];
		throw err;
	});
	if (!known && !siteTargets(containers).some((t) => t.ref === ref))
		throw new SiteError('container', 'not found');
	const address = ref && port ? containerAddress(ref, port, containers) : null;
	if (address && leadsToPanel(address, thisPanel()))
		throw new SiteError('containerPort', PANEL_TARGET);
}

/** Fills in the addresses without loading the proxy (the caller does that next). */
export async function resolveContainerSites(): Promise<void> {
	// a first site of a container: its events are followed from now on
	watch?.look();
	refreshAddresses(await listContainers(true, false));
}

/**
 * Which address changes Caddy has: a count of changes and the count the last successful load
 * covered. A flag would let a load that started before a change mark that change as loaded.
 */
export class LoadTracker {
	#wanted = 0;
	#loaded = 0;
	changed(): void {
		this.#wanted++;
	}
	get behind(): boolean {
		return this.#loaded < this.#wanted;
	}
	/** Loads when behind; a failed load leaves it behind, so the next round tries again. */
	async catchUp(load: () => Promise<unknown>): Promise<void> {
		if (!this.behind) return;
		const covers = this.#wanted;
		await load();
		this.#loaded = Math.max(this.#loaded, covers);
	}
}

const tracker = new LoadTracker();
/** Follows containers that moved, stopped or came back. A failed load is tried again next time. */
export async function syncContainerSites(): Promise<void> {
	if (!listSites().some((s) => s.kind === 'container')) return;
	if (refreshAddresses(await listContainers(true, false))) tracker.changed();
	await tracker.catchUp(() => applyCaddy());
}

/** Right after the panel itself changed containers; the regular round catches what fails here. */
export const followContainers = (): Promise<void> => syncContainerSites().catch(() => undefined);

/**
 * The whole list is read this often whatever Docker tells: what an event stream missed (an agent
 * that is older than the panel, a stream that ended unseen) is found by then.
 */
export const SAFETY_SYNC_MS = 5 * 60_000;
/** Docker tells a restart as several events (die, stop, start): the list is read once after them. */
const SETTLE_MS = 500;
/** Containers that change without end are looked at all the same: one that starts again and again
 * kept the new address of the others waiting for as long as it did. */
const SETTLE_MAX_MS = 5_000;
/** After the panel's start: the containers may have moved while it was away. */
const FIRST_ROUND_MS = 5_000;
const RETRY_MS: [number, number] = [5_000, 60_000];
let timer: ReturnType<typeof setTimeout> | null = null;

export type ContainerWatch = {
	/** Starts or ends the event stream as container sites come and go; no reading of the list. */
	look(): void;
	stop(): void;
	readonly following: boolean;
};
/**
 * Follows Docker's own events while a site leads to a container, and reads the list when one says
 * that a container changed. The list was read every five seconds for as long as the panel ran, a
 * heavy question each time, although nothing had happened for days.
 */
export function watchContainers(o: {
	wanted: () => boolean;
	sync: () => Promise<void>;
	follow: (onEvent: () => void) => { done: Promise<unknown>; close: () => void };
	settleMs?: number;
	settleMaxMs?: number;
	retryMs?: [number, number];
}): ContainerWatch {
	const [first, max] = o.retryMs ?? RETRY_MS;
	let stream: ReturnType<typeof o.follow> | null = null;
	let settle: ReturnType<typeof setTimeout> | undefined;
	/** When the first change came that was not looked at yet. */
	let since: number | null = null;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let wait = first;
	let stopped = false;
	const changed = (): void => {
		wait = first;
		clearTimeout(settle);
		since ??= performance.now();
		const left = since + (o.settleMaxMs ?? SETTLE_MAX_MS) - performance.now();
		settle = setTimeout(
			() => {
				since = null;
				void o.sync().catch(() => undefined);
			},
			Math.max(0, Math.min(o.settleMs ?? SETTLE_MS, left))
		);
		settle.unref();
	};
	const look = (): void => {
		if (stopped) return;
		if (!o.wanted()) {
			clearTimeout(retry);
			retry = undefined;
			const s = stream;
			stream = null;
			s?.close();
			return;
		}
		if (stream || retry) return;
		const s = o.follow(changed);
		stream = s;
		void s.done
			.catch(() => undefined)
			.then(() => {
				if (stream !== s) return;
				stream = null;
				if (stopped) return;
				// the agent restarted or does not know the stream: again later, the safety round meanwhile
				retry = setTimeout(() => {
					retry = undefined;
					look();
				}, wait);
				retry.unref();
				wait = Math.min(wait * 2, max);
			});
	};
	return {
		look,
		stop: () => {
			stopped = true;
			clearTimeout(settle);
			clearTimeout(retry);
			stream?.close();
			stream = null;
		},
		get following() {
			return stream !== null;
		}
	};
}

const hasContainerSites = (): boolean => listSites().some((s) => s.kind === 'container');
let watch: ContainerWatch | null = null;

/** Containers are also changed outside the panel (compose, a crash, a reboot), so this keeps looking. */
export function startContainerSites(): void {
	if (timer) return;
	let failing = false;
	const sync = async (): Promise<void> => {
		try {
			await syncContainerSites();
			failing = false;
		} catch (err) {
			// said once, not at every look while Docker is stopped
			if (!failing) log.warn({ err }, 'container sites not refreshed');
			failing = true;
		}
	};
	watch = watchContainers({
		wanted: hasContainerSites,
		sync,
		follow: (onEvent) =>
			streamOp('docker.events.follow', {}, (event) => {
				if (event === 'log') onEvent();
			})
	});
	const round = async () => {
		watch?.look();
		await sync();
		timer = setTimeout(() => void round(), SAFETY_SYNC_MS);
		timer.unref();
	};
	timer = setTimeout(() => void round(), FIRST_ROUND_MS);
	timer.unref();
}

export type Probe =
	| { kind: 'ok' }
	/** Nothing answers on the port, or not in HTTP. */
	| { kind: 'silent' }
	/** The program sends visitors to another address: it has its own address setting. */
	| { kind: 'redirect'; to: string };

/** Reads the answer of `GET /` the way a visitor of the domain would get it. */
export function readAnswer(
	status: number,
	location: string | undefined,
	domains: readonly string[]
): Probe {
	if (status < 300 || status > 399 || !location) return { kind: 'ok' };
	let to: URL;
	try {
		to = new URL(location, `http://${domains[0]}/`);
	} catch {
		return { kind: 'ok' };
	}
	const bare = (h: string) => h.replace(/^www\./, '');
	const own = domains.some((d) => bare(d) === bare(to.hostname)) && !to.port;
	return own ? { kind: 'ok' } : { kind: 'redirect', to: to.origin };
}

/** E2E seam: no container and no web server answers there. */
const played = <T>(answer: () => T, ask: () => Promise<T>): Promise<T> =>
	fake() ? Promise.resolve(answer()) : ask();

/** The first page of `name` at an address of this machine; no redirect is followed. Null: no answer. */
export const askHttp = (
	to: { host: string; port: number },
	name: string,
	tls: boolean
): Promise<{ ok: boolean; status: number | null; trusted: boolean | null }> =>
	played<{ ok: boolean; status: number | null; trusted: boolean | null }>(
		() => ({ ok: true, status: 200, trusted: tls ? true : null }),
		() =>
			new Promise((resolve) => {
				const options = { ...to, path: '/', timeout: 10_000, headers: { host: name } };
				const answer = (res: http.IncomingMessage): void => {
					const status = res.statusCode ?? 0;
					const trusted = res.socket instanceof TLSSocket ? res.socket.authorized : null;
					res.destroy();
					resolve({ ok: status > 0 && status < 500, status, trusted });
				};
				const req = tls
					? // the way is asked; whether browsers trust the certificate is told beside it
						https.get({ ...options, servername: name, rejectUnauthorized: false }, answer)
					: http.get(options, answer);
				req.on('timeout', () => req.destroy(new Error('timeout')));
				req.on('error', () => resolve({ ok: false, status: null, trusted: null }));
			})
	);

/** Where a name leads, as the name servers of this server tell it; null: nobody could say. */
export type NameLeads = 'here' | 'elsewhere' | 'none' | null;
export const leadsHere = (name: string): Promise<NameLeads> =>
	played<NameLeads>(
		() => 'here',
		async () => {
			let found: string[];
			try {
				found = await resolveName(name, { ms: 5000 });
			} catch (e) {
				return e instanceof NameError && !e.unanswered ? 'none' : null;
			}
			const own = await serverAddresses().catch(() => null);
			if (!own) return null;
			return found.some((ip) => ip === own.v4 || ip === own.v6) ? 'here' : 'elsewhere';
		}
	);

/** Asks the container for its first page under the site's domain. */
export function probeSite(
	upstream: string,
	domains: readonly string[],
	tls: boolean
): Promise<Probe> {
	return played<Probe>(
		// a domain says which answer it plays
		() =>
			domains[0].startsWith('moved-')
				? { kind: 'redirect', to: 'http://localhost:8090' }
				: { kind: 'ok' },
		() => probe(upstream, domains, tls)
	);
}
function probe(upstream: string, domains: readonly string[], tls: boolean): Promise<Probe> {
	const i = upstream.lastIndexOf(':');
	return new Promise((resolve) => {
		const req = http.get(
			{
				host: upstream.slice(0, i),
				port: Number(upstream.slice(i + 1)),
				path: '/',
				timeout: 5_000,
				headers: { host: domains[0], 'x-forwarded-proto': tls ? 'https' : 'http' }
			},
			(res) => {
				res.destroy();
				resolve(readAnswer(res.statusCode ?? 0, res.headers.location, domains));
			}
		);
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', () => resolve({ kind: 'silent' }));
	});
}
