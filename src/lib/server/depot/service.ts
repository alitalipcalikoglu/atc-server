// The backup service as a whole: set up, its servers added, changed and removed, switched on and off,
// taken away. It is one Compose stack of the panel's own; without it nothing of this runs.
import { asc, eq } from 'drizzle-orm';
import { connectionCode, depotUser, type DepotState } from '#lib/depot.js';
import * as m from '#lib/paraglide/messages.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { applyCaddy, caddyLater } from '#lib/server/caddy/load.js';
import { EMPTY_RULES } from '#lib/server/caddy/site-schema.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { site, stack } from '#lib/server/db/schema.js';
import {
	createStack,
	deleteStack,
	dropStack,
	stackJob,
	updateStack,
	type StackRow
} from '#lib/server/docker/stacks.js';
import { follow, runningJob, startJob, type Job } from '#lib/server/platform/jobs.js';
import { log } from '#lib/server/log.js';
import { resolveContainerSites } from '#lib/server/sites/container-sites.js';
import { domainConflicts, panelSite } from '#lib/server/sites/names.js';
import { pointDomains } from '#lib/server/sites/site-dns.js';
import { listSites, parseDomains, type SiteRow } from '#lib/server/sites/site-rows.js';
import { saveSiteRules } from '#lib/server/sites/site-rules.js';
import { createSite, deleteSite } from '#lib/server/sites/sites.js';
import type { DockerContainer } from '#lib/shared/agent/ops.js';
import { DEPOT_STACK, depotFolder } from '#lib/shared/depot-stack.js';
import { errMessage } from '#lib/shared/error-message.js';
import { siteUrl } from '#lib/sites.js';
import {
	dataVolume,
	depotCompose,
	depotEnv,
	GATEWAY,
	GATEWAY_PORT,
	isKeeper,
	servicesOf
} from './files.js';
import {
	changeClient,
	deleteClient,
	forgetDepot,
	getClient,
	getDepot,
	insertClient,
	listClients,
	leaves,
	saveDepot,
	servedClients,
	secretsOfClient,
	type ClientLimits,
	type DepotClientRow
} from './store.js';

export const DEPOT_JOB = 'depot.change';
export const depotWorkRunning = (): Job | undefined => runningJob(DEPOT_JOB);

export function depotState(
	enabled: boolean,
	containers: readonly Pick<DockerContainer, 'composeProject' | 'state' | 'status'>[] | null,
	/** How many containers there are when all of them run: the gateway and two of each server. */
	wanted: number
): DepotState {
	if (!enabled) return 'off';
	if (!containers) return 'unknown';
	const own = containers.filter((c) => c.composeProject === DEPOT_STACK);
	if (own.filter((c) => c.state === 'running').length < wanted) return 'stopped';
	if (own.some((c) => c.status.includes('(unhealthy)'))) return 'unhealthy';
	return own.some((c) => c.status.includes('health: starting')) ? 'starting' : 'running';
}
export const containersOf = (clients: number): number => 1 + 2 * clients;

const stackRow = (db: Db): StackRow | undefined =>
	db.select().from(stack).where(eq(stack.name, DEPOT_STACK)).get();
const needStack = (db: Db): StackRow => {
	const row = stackRow(db);
	const s = getDepot(db);
	if (s?.leaving) throw new Error(m.depot_leaving_title());
	if (!row || !s) throw new Error(m.depot_error_none());
	return row;
};

/** An account nobody gets (`depotUser` ends no name so). */
const TRIAL = 'trial-0';
const GATEWAY_REF = `${DEPOT_STACK}/${GATEWAY}`;
/** The site the other servers come in through; the owner may have changed its name, or removed it. */
export const depotSite = (db: Db = getDb()): SiteRow | undefined =>
	db.select().from(site).where(eq(site.container, GATEWAY_REF)).orderBy(asc(site.createdAt)).get();

/** `https://<name>`, without a slash at its end; null without a site. */
export function depotAddress(db: Db = getDb()): string | null {
	const s = depotSite(db);
	if (!s) return null;
	// the address counts while the site is switched off too
	return (
		siteUrl({ domains: parseDomains(s), tls: s.tls, enabled: true })?.replace(/\/$/, '') ?? null
	);
}

export function codeOf(c: DepotClientRow, db: Db = getDb()): string {
	const at = depotAddress(db);
	if (!at) throw new Error(m.depot_error_no_address());
	return connectionCode({ url: `${at}/${c.user}/`, ...secretsOfClient(c) });
}

const composeNow = (db: Db): string =>
	depotCompose(servedClients(db), Intl.DateTimeFormat().resolvedOptions().timeZone);
const envNow = (db: Db): string => depotEnv(servedClients(db).map(secretsOfClient));

/**
 * Makes the volume of a server. The agent refuses a folder that is not there (the disk is not
 * mounted) and one another user could swap for a link: said in words the owner can act on.
 */
const makeVolume = (folder: string, mount: string | null, user: string, via: AgentLike) =>
	via
		.call(
			'docker.volume.create',
			{
				name: dataVolume(user),
				stack: DEPOT_STACK,
				folder: depotFolder(folder, user),
				...(mount ? { mount } : {})
			},
			{ timeoutMs: 60_000 }
		)
		.catch((e: unknown) => {
			const { code } = e as { code?: string };
			if (code === 'not_found' || code === 'conflict')
				throw new FolderRefused(m.depot_error_folder_gone({ folder }));
			if (code === 'forbidden') throw new FolderRefused(m.depot_error_folder_open({ folder }));
			throw e;
		});
export class FolderRefused extends Error {}

/** Whether the service can keep backups there, before anything is made; answers the disk it is on. */
async function tryFolder(folder: string, via: AgentLike): Promise<string | null> {
	const { mount = null } = await makeVolume(folder, null, TRIAL, via);
	await via.call('docker.volume.remove', { name: dataVolume(TRIAL) }, { timeoutMs: 60_000 });
	// not recursive: what is in it, if anything, is not this look's
	await via
		.call(
			'fs.delete',
			{ paths: [depotFolder(folder, TRIAL)], recursive: false },
			{ timeoutMs: 20_000 }
		)
		.catch(() => undefined);
	return mount;
}

/** Folders of servers that were taken out while their backups stayed, beside those of the others. */
const foldersThere = (folder: string, via: AgentLike): Promise<string[]> =>
	via
		.call('fs.list', { path: `${folder}/${DEPOT_STACK}`, hidden: true }, { timeoutMs: 60_000 })
		.then(
			(r) => r.entries.map((e) => e.name),
			(e: unknown) => {
				if ((e as { code?: string }).code === 'not_found') return [];
				throw e;
			}
		);

/** The file for the servers there are now, their folders, and a start that brings all in line. */
async function bringUp(row: StackRow, emit: (l: string) => void, db: Db, via: AgentLike) {
	const s = getDepot(db);
	const served = servedClients(db);
	for (const { user } of served) await makeVolume(s?.folder ?? '', s?.mount ?? null, user, via);
	await updateStack(row, composeNow(db), envNow(db), via);
	// a full disk or a repository the keeper cannot clean says nothing about this start: no server
	// could be taken out to make room, nor any other one changed
	await follow(stackJob(row, 'up', { via, notItsHealth: isKeeper }), emit);
	for (const c of served) if (c.work) changeClient(c.user, { work: null }, db);
	await resolveContainerSites();
	await applyCaddy(db).catch((err: unknown) => caddyLater(err, () => applyCaddy(db)));
}

const work = (run: (emit: (l: string) => void) => Promise<unknown>): Job =>
	startJob(
		DEPOT_JOB,
		async (emit) => {
			await run(emit);
			return { ok: true };
		},
		{ exclusive: true }
	);
/** Before anything is written: a second change would write its own file over the first one's. */
const needRest = (): void => {
	if (depotWorkRunning()) throw new Error(m.depot_error_busy());
};

export type DepotSetup = { folder: string; domain: string; https: boolean; dns: boolean };

export class DomainTaken extends Error {}
let settingUp = false;

/** Makes the service without a server in it; what could not be made is taken back before it throws. */
export async function installDepot(
	{ folder, domain, https, dns }: DepotSetup,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<Job> {
	needRest();
	if (settingUp || getDepot(db)) throw new Error(m.depot_error_exists());
	if (domainConflicts([domain], listSites(db), undefined, panelSite(), db).length)
		throw new DomainTaken(m.sites_error_domain_taken({ domains: domain }));
	settingUp = true;
	let row: StackRow | undefined;
	let made: SiteRow | undefined;
	try {
		const mount = await tryFolder(folder, via);
		row = await createStack(DEPOT_STACK, composeNow(db), envNow(db), via);
		made = createSite(
			{
				name: m.depot_site_name(),
				domains: [domain],
				kind: 'container',
				container: GATEWAY_REF,
				containerPort: GATEWAY_PORT,
				tls: https ? 'auto' : 'none',
				spa: false
			},
			db
		);
		// one backup is thousands of requests
		saveSiteRules(made.id, { ...EMPTY_RULES, log: false }, db);
		saveDepot({ folder, mount, enabled: true }, db);
		const stackMade = row;
		return work(async (emit) => {
			await bringUp(stackMade, emit, db, via);
			for (const f of dns ? (await pointDomains([domain])).failed : [])
				emit(`!! DNS ${f.domain}: ${f.error}`);
		});
	} catch (e) {
		forgetDepot(db);
		if (made) deleteSite(made.id, db);
		if (row) await dropStack(row, via);
		throw e;
	} finally {
		settingUp = false;
	}
}

/**
 * Adds a server and starts what is its own. When that does not start, the server is taken out again:
 * its code would lead nowhere.
 */
export async function addClient(
	limits: ClientLimits,
	db: Db = getDb(),
	via: AgentLike = agent
): Promise<{ job: Job; user: string }> {
	needRest();
	const s = getDepot(db);
	if (!s) throw new Error(m.depot_error_none());
	if (!s.enabled) throw new Error(m.depot_error_off());
	if (!depotAddress(db)) throw new Error(m.depot_error_no_address());
	// a server taken out may have left its backups: they are not handed to the next one of its name
	const there = await foldersThere(s.folder, via);
	needRest();
	const row = needStack(db);
	const { user } = insertClient(
		depotUser(limits.name, [...there, ...listClients(db).map((c) => c.user)]),
		limits,
		db
	);
	try {
		const job = work(async (emit) => {
			try {
				await bringUp(row, emit, db, via);
			} catch (e) {
				changeClient(user, { work: 'remove' }, db);
				const warn = (err: unknown) =>
					log.warn({ err, user }, 'a server that did not start was not taken out whole');
				await clearAway(row, user, false, db, via)
					.then(() => dropUnused(s.folder, user, via))
					.catch(warn);
				// nobody was given its code; what is left of it goes with the next start
				deleteClient(user, db);
				await bringUp(row, emit, db, via).catch(warn);
				throw e;
			}
		});
		return { job, user };
	} catch (e) {
		deleteClient(user, db);
		throw e;
	}
}

const needClient = (user: string, db: Db): DepotClientRow => {
	const c = getClient(user, db);
	if (!c) throw new Error(m.depot_error_client_gone());
	return c;
};

/** Null: nothing of what runs changes with it. */
export function editClient(
	user: string,
	limits: ClientLimits,
	db: Db = getDb(),
	via: AgentLike = agent
): Job | null {
	needRest();
	const row = needStack(db);
	const before = needClient(user, db);
	// asked for from a page that was open before
	if (leaves(before)) throw new Error(m.depot_leaving());
	changeClient(user, limits, db);
	const same = before.keepDays === limits.keepDays && before.maxBytes === limits.maxBytes;
	if (same || !getDepot(db)?.enabled) return null;
	changeClient(user, { work: 'start' }, db);
	return work((emit) =>
		bringUp(row, emit, db, via).catch(async (e: unknown) => {
			changeClient(user, { keepDays: before.keepDays, maxBytes: before.maxBytes }, db);
			// the keeper may run with the new time already: it would remove what is to stay
			await bringUp(row, emit, db, via).catch((err: unknown) =>
				log.warn({ err, user }, 'the limits of a server were not put back')
			);
			throw e;
		})
	);
}

/** The volume of a server, and with `data` the backups in it. */
async function dropData(user: string, folder: string, data: boolean, via: AgentLike) {
	const gone = (e: unknown) => {
		if ((e as { code?: string }).code !== 'not_found') throw e;
	};
	for (const name of [dataVolume(user), `${DEPOT_STACK}_${user}-cache`])
		await via.call('docker.volume.remove', { name }, { timeoutMs: 120_000 }).catch(gone);
	if (!data) return;
	await via
		.call(
			'fs.delete',
			{ paths: [depotFolder(folder, user)], recursive: true },
			{ timeoutMs: 30 * 60_000 }
		)
		.catch(gone);
}

/** The folder of a server that never started: only when no repository was made in it. */
async function dropUnused(folder: string, user: string, via: AgentLike): Promise<void> {
	const dir = depotFolder(folder, user);
	const { entries } = await via.call('fs.list', { path: dir, hidden: true }, { timeoutMs: 20_000 });
	if (entries.some((e) => e.name === user)) return;
	await via.call('fs.delete', { paths: [dir], recursive: true }, { timeoutMs: 60_000 });
}

/**
 * Takes a server's services away, then its volumes and with `data` its backups. Its services by
 * themselves: the others, which a full disk may keep from starting, have no say in making room.
 */
async function clearAway(row: StackRow, user: string, data: boolean, db: Db, via: AgentLike) {
	const s = getDepot(db);
	// on an empty folder where the disk is to be, everything is "gone" already
	if (data) await makeVolume(s?.folder ?? '', s?.mount ?? null, user, via);
	await updateStack(row, composeNow(db), envNow(db), via);
	await stopClient(user, via);
	await dropData(user, s?.folder ?? '', data, via);
}

async function stopClient(user: string, via: AgentLike): Promise<void> {
	const { containers } = await via.call(
		'docker.containers',
		{ all: true, managed: false, images: false },
		{ timeoutMs: 30_000 }
	);
	// by the label: a start that was cut leaves a container under another name
	const own = servicesOf(user);
	for (const c of containers)
		if (
			c.composeProject === DEPOT_STACK &&
			own.includes(c.labels['com.docker.compose.service'] ?? '')
		)
			await via.call(
				'docker.container.action',
				{ id: c.id, action: 'remove', timeoutSec: 10 },
				{ timeoutMs: 60_000 }
			);
}

/** Ends what `work` says of a server on its way out; last goes its record, so it can be done again. */
async function takeOut(
	row: StackRow,
	user: string,
	emit: (l: string) => void,
	db: Db,
	via: AgentLike
): Promise<void> {
	await clearAway(row, user, getClient(user, db)?.work === 'erase', db, via);
	deleteClient(user, db);
	emit(m.depot_removed({ user }));
	if (getDepot(db)?.enabled) await bringUp(row, emit, db, via);
}

/** Takes a server out; its backups go only with `data`. */
export function removeClient(
	user: string,
	data: boolean,
	db: Db = getDb(),
	via: AgentLike = agent
): Job {
	needRest();
	const row = needStack(db);
	needClient(user, db);
	return work((emit) => {
		changeClient(user, { work: data ? 'erase' : 'remove' }, db);
		return takeOut(row, user, emit, db, via);
	});
}

/**
 * Finishes what a panel that stopped half way left; null when nothing is. Backups are not deleted
 * here: the record may come from an older copy of the panel's data, and the name have a new owner.
 */
export function finishDepot(
	db: Db = getDb(),
	via: AgentLike = agent,
	done: () => void = () => undefined
): Job | null {
	const row = stackRow(db);
	const s = getDepot(db);
	const left = listClients(db).filter((c) => c.work);
	if (!row || !s || s.leaving || depotWorkRunning()) return null;
	if (!left.some((c) => s.enabled || leaves(c))) return null;
	return work(async (emit) => {
		for (const c of left.filter((x) => x.work === 'erase')) await stopClient(c.user, via);
		for (const c of left.filter((x) => x.work === 'remove'))
			await takeOut(row, c.user, emit, db, via);
		if (s.enabled) await bringUp(row, emit, db, via);
		done();
	});
}

export function switchDepot(on: boolean, db: Db = getDb(), via: AgentLike = agent): Job {
	needRest();
	const row = needStack(db);
	const s = getDepot(db)!;
	return work(async (emit) => {
		if (on) {
			saveDepot({ ...s, enabled: true }, db);
			return bringUp(row, emit, db, via);
		}
		await follow(stackJob(row, 'down', { via }), emit);
		saveDepot({ ...s, enabled: false }, db);
	});
}

/** Takes the service away with its site; the backups of the servers go only with `data`. */
export function removeDepot(data: boolean, db: Db = getDb(), via: AgentLike = agent): Job {
	needRest();
	const s = getDepot(db);
	if (!s) throw new Error(m.depot_error_none());
	return work(async (emit) => {
		const row = stackRow(db);
		const users = listClients(db).map((c) => c.user);
		if (data) for (const user of users) await makeVolume(s.folder, s.mount, user, via);
		// from here on it can only be removed; a stop that fails leaves it as it was
		saveDepot({ ...s, leaving: true }, db);
		try {
			if (row) await follow(deleteStack(row, true, { via }), emit);
		} catch (e) {
			saveDepot(s, db);
			throw e;
		}
		for (const user of users) await dropData(user, s.folder, data, via);
		const address = depotSite(db);
		if (address) deleteSite(address.id, db);
		forgetDepot(db);
		await applyCaddy(db).catch((err: unknown) => {
			emit(errMessage(err));
			caddyLater(err, () => applyCaddy(db));
		});
	});
}
