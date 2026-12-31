// The backup service watched: does it run, do the backups of every server still come, and is the
// place one of them may use filling up.
import type { DepotState } from '#lib/depot.js';
import { agent, type AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { listContainers } from '#lib/server/docker/docker.js';
import { log } from '#lib/server/log.js';
import { fire, resolveMissing } from '#lib/server/notify/events.js';
import { say } from '#lib/server/notify/text.js';
import { depotFolder } from '#lib/shared/depot-stack.js';
import { containersOf, depotState, depotWorkRunning, finishDepot } from './service.js';
import { changeClient, getClient, getDepot, servedClients, type DepotClientRow } from './store.js';

const DEPOT_FULL_PERCENT = 90;
const DAY_MS = 86_400_000;
type Deps = { db?: Db; now?: () => Date };

/** What a server has here: the size of its folder, and when the last backup of it came in. */
async function look(user: string, folder: string, via: AgentLike) {
	const dir = depotFolder(folder, user);
	const { bytes } = await via.call(
		'fs.du',
		{ path: dir, files: false },
		{ timeoutMs: 10 * 60_000 }
	);
	const newest = await via
		.call(
			'fs.list',
			{ path: `${dir}/${user}/snapshots`, hidden: true, sort: 'mtime', order: 'desc', limit: 1 },
			{ timeoutMs: 60_000 }
		)
		// nothing was ever sent
		.catch((e: unknown) => {
			if ((e as { code?: string }).code === 'not_found') return { entries: [] };
			throw e;
		});
	return { usedBytes: bytes, lastBackupAt: newest.entries[0]?.mtime ?? null };
}

/** Looks at every server's folder and keeps what it found; one that cannot be read keeps its figures. */
export async function lookAtClients(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	const s = getDepot(db);
	if (!s) return;
	for (const { user } of servedClients(db))
		try {
			const found = await look(user, s.folder, via);
			if (getClient(user, db))
				changeClient(user, { ...found, lookedAt: new Date().toISOString() }, db);
		} catch (err) {
			log.warn({ err, user }, 'the folder of a server of the backup service was not read');
		}
}

let badLooks = 0;
/** `state`: `unknown` while Docker does not answer or the service is being changed. */
export function evaluateDepot(state: DepotState, deps: Deps = {}): void {
	if (state === 'unknown') return;
	const bad = state === 'stopped' || state === 'unhealthy';
	if (bad) badLooks++;
	else if (state !== 'starting') badLooks = 0;
	// one look may fall into a restart
	if (bad && badLooks >= 2)
		fire(
			'depot.down',
			'depot',
			{
				severity: 'critical',
				title: say(state === 'stopped' ? 'depot_down' : 'depot_unhealthy'),
				body: say(state === 'stopped' ? 'depot_down_body' : 'depot_unhealthy_body'),
				data: {}
			},
			deps
		);
	if (state === 'running' || state === 'off')
		resolveMissing('depot.down', [], () => say(state === 'off' ? 'depot_off' : 'depot_up'), deps);
}

const lastSign = (c: DepotClientRow): number => Date.parse(c.lastBackupAt ?? c.createdAt);

export function evaluateClients(clients: readonly DepotClientRow[], deps: Deps = {}): void {
	const now = (deps.now ?? (() => new Date()))().getTime();
	const quiet: string[] = [];
	const full: string[] = [];
	for (const c of clients) {
		const days = Math.floor((now - lastSign(c)) / DAY_MS);
		if (c.lookedAt && c.quietDays > 0 && days >= c.quietDays) {
			quiet.push(c.user);
			fire(
				'depot.quiet',
				c.user,
				{
					severity: 'warning',
					title: say(c.lastBackupAt ? 'depot_quiet' : 'depot_never', { name: c.name, days }),
					body: say('depot_quiet_body'),
					data: { user: c.user, days }
				},
				deps
			);
		}
		const percent = c.maxBytes ? Math.round(((c.usedBytes ?? 0) / c.maxBytes) * 100) : 0;
		if (percent >= DEPOT_FULL_PERCENT) {
			full.push(c.user);
			fire(
				'depot.full',
				c.user,
				{
					severity: percent >= 98 ? 'critical' : 'warning',
					title: say('depot_full', { name: c.name, percent }),
					body: say('depot_full_body'),
					data: { user: c.user, percent }
				},
				deps
			);
		}
	}
	const nameOf = (user: string) => clients.find((c) => c.user === user)?.name ?? user;
	resolveMissing('depot.quiet', quiet, (k) => say('depot_quiet_ok', { name: nameOf(k) }), deps);
	resolveMissing('depot.full', full, (k) => say('depot_full_ok', { name: nameOf(k) }), deps);
}

const LOOK_EVERY_MS = 55 * 60_000;
let lookedAt = -Infinity;
/** What the panel left half done when it stopped is finished; tried for an hour, a disk may come late. */
let finished = false;
let tries = 0;
function finishLeft(db: Db, via: AgentLike): void {
	if (finished || tries >= 6 || depotWorkRunning()) return;
	tries++;
	if (!finishDepot(db, via, () => (finished = true))) finished = true;
}

/** Every ten minutes; the folders, whose size takes a walk through all their files, once an hour. */
export async function depotTurn(db: Db = getDb(), via: AgentLike = agent): Promise<void> {
	const s = getDepot(db);
	const deps = { db };
	if (!s?.enabled || s.leaving) {
		// switched off no backup can come: that is no news
		evaluateDepot('off', deps);
		evaluateClients([], deps);
		return finishLeft(db, via);
	}
	if (depotWorkRunning()) return;
	const clients = servedClients(db).length;
	const containers = await listContainers(true, false).catch(() => null);
	evaluateDepot(depotState(true, containers, containersOf(clients)), deps);
	// after the look: while it does not go through, a stop is told of all the same
	finishLeft(db, via);
	if (performance.now() - lookedAt >= LOOK_EVERY_MS) {
		lookedAt = performance.now();
		await lookAtClients(db, via);
	}
	evaluateClients(servedClients(db), deps);
}
