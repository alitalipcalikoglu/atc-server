// Sites bound to a Docker container. The site remembers the container by name and the port inside it;
// its address is asked from the engine, because Docker hands out a new one whenever the container is
// recreated. `site.upstream` holds the address found last: it is null while the container is not
// running, so that an address given to another container meanwhile is never served under this domain.
import { fake } from '#lib/server/fake.js';
import http from 'node:http';
import { eq } from 'drizzle-orm';
import { containerRef, webPorts, type LinkedSite, type SiteTarget } from '#lib/docker.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site } from '#lib/server/db/schema.js';
import { listContainers } from '#lib/server/docker.js';
import { log } from '#lib/server/log.js';
import {
	applyCaddy,
	listSites,
	PANEL_TARGET,
	parseDomains,
	SiteError,
	type SiteRow
} from '#lib/server/sites.js';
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
	listContainers(true).then(siteTargets, () => []);

/**
 * Where the container answers right now, or null. A port published on the server comes first: it
 * works with every network driver and stays the same when the container is recreated.
 */
export function containerAddress(
	ref: string,
	port: number,
	containers: readonly DockerContainer[]
): string | null {
	const c = containers
		.filter((x) => containerRef(x) === ref && running(x))
		.sort((a, b) => a.name.localeCompare(b.name))[0];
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

/** Writes the current addresses into the rows; true when one changed. */
export function refreshAddresses(
	containers: readonly DockerContainer[],
	db: Db = getDb()
): boolean {
	let changed = false;
	for (const r of listSites(db)) {
		if (r.kind !== 'container' || !r.container || !r.containerPort) continue;
		const upstream = containerAddress(r.container, r.containerPort, containers);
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
	refreshAddresses(await listContainers(true));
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
	if (refreshAddresses(await listContainers(true))) tracker.changed();
	await tracker.catchUp(() => applyCaddy());
}

/** Right after the panel itself changed containers; the regular round catches what fails here. */
export const followContainers = (): Promise<void> => syncContainerSites().catch(() => undefined);

const SYNC_MS = 5_000;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Containers are also changed outside the panel (compose, a crash, a reboot), so this keeps looking. */
export function startContainerSites(): void {
	if (timer) return;
	let failing = false;
	const round = async () => {
		try {
			await syncContainerSites();
			failing = false;
		} catch (err) {
			// said once, not every five seconds while Docker is stopped
			if (!failing) log.warn({ err }, 'container sites not refreshed');
			failing = true;
		}
		timer = setTimeout(() => void round(), SYNC_MS);
		timer.unref();
	};
	timer = setTimeout(() => void round(), SYNC_MS);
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

/** Asks the container for its first page under the site's domain. */
export function probeSite(
	upstream: string,
	domains: readonly string[],
	tls: boolean
): Promise<Probe> {
	// E2E seam: no container answers there; a domain says which answer it plays
	if (fake())
		return Promise.resolve(
			domains[0].startsWith('moved-')
				? { kind: 'redirect', to: 'http://localhost:8090' }
				: { kind: 'ok' }
		);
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
