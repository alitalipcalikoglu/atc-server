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
import { dataVolume, depotCompose, depotEnv, GATEWAY, GATEWAY_PORT } from './files.js';
import {
	changeClient,
	deleteClient,
	forgetDepot,
	getClient,
	getDepot,
	insertClient,
	listClients,
	restoreClient,
	saveDepot,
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
	if (!row || !getDepot(db)) throw new Error(m.depot_error_none());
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
	depotCompose(listClients(db), Intl.DateTimeFormat().resolvedOptions().timeZone);
const envNow = (db: Db): string => depotEnv(listClients(db).map(secretsOfClient));

/**
 * Makes the volume of a server. The agent refuses a folder that is not there (the disk is not
 * mounted) and one another user could swap for a link: said in words the owner can act on.
 */
const makeVolume = (folder: string, user: string, via: AgentLike) =>
	via
		.call(
			'docker.volume.create',
			{ name: dataVolume(user), stack: DEPOT_STACK, folder: depotFolder(folder, user) },
			{ timeoutMs: 60_000 }
		)
		.catch((e: unknown) => {
			const { code } = e as { code?: string };
			if (code === 'not_found') throw new FolderRefused(m.depot_error_folder_gone({ folder }));
			if (code === 'forbidden') throw new FolderRefused(m.depot_error_folder_open({ folder }));
			throw e;
		});
export class FolderRefused extends Error {}

/** Whether the service can keep backups there, before anything is made. */
async function tryFolder(folder: string, via: AgentLike): Promise<void> {
	await makeVolume(folder, TRIAL, via);
	await via.call('docker.volume.remove', { name: dataVolume(TRIAL) }, { timeoutMs: 60_000 });
	// not recursive: what is in it, if anything, is not this look's
	await via
		.call(
			'fs.delete',
			{ paths: [depotFolder(folder, TRIAL)], recursive: false },
			{ timeoutMs: 20_000 }
		)
		.catch(() => undefined);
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
	const folder = getDepot(db)?.folder ?? '';
	for (const { user } of listClients(db)) await makeVolume(folder, user, via);
	await updateStack(row, composeNow(db), envNow(db), via);
	await follow(stackJob(row, 'up', { via }), emit);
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
		await tryFolder(folder, via);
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
		saveDepot({ folder, enabled: true }, db);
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
	const takeOut = () => deleteClient(user, db);
	try {
		const job = work(async (emit) => {
			try {
				await bringUp(row, emit, db, via);
			} catch (e) {
				takeOut();
				await bringUp(row, emit, db, via).catch((err: unknown) =>
					log.warn({ err }, 'the backup service did not start again without the new server')
				);
				throw e;
			}
		});
		return { job, user };
	} catch (e) {
		takeOut();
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
	changeClient(user, limits, db);
	const same = before.keepDays === limits.keepDays && before.maxBytes === limits.maxBytes;
	if (same || !getDepot(db)?.enabled) return null;
	return work((emit) =>
		bringUp(row, emit, db, via).catch((e: unknown) => {
			changeClient(user, { keepDays: before.keepDays, maxBytes: before.maxBytes }, db);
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

/** Takes a server out; its backups go only with `data`. */
export function removeClient(
	user: string,
	data: boolean,
	db: Db = getDb(),
	via: AgentLike = agent
): Job {
	needRest();
	const row = needStack(db);
	const c = needClient(user, db);
	return work(async (emit) => {
		const s = getDepot(db);
		// out of the record first: the file is made from it, and its containers go with the start
		deleteClient(user, db);
		try {
			if (s?.enabled) await bringUp(row, emit, db, via);
			else await updateStack(row, composeNow(db), envNow(db), via);
		} catch (e) {
			restoreClient(c, db);
			throw e;
		}
		await dropData(user, s?.folder ?? '', data, via);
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
		if (row) await follow(deleteStack(row, true, { via }), emit);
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
