// The short stop during a backup, for the apps and stacks the admin chose. Files and databases that
// are copied one after the other while an app writes to both may not fit together; with the app
// stopped they are of one moment. What was stopped is written down first, so a panel that ends in the
// middle starts it again at its next start.
import { DatabaseBusyError, withDatabase } from '#lib/server/databases/holds.js';
import { listDatabases } from '#lib/server/databases/rows.js';
import { appOfProcess } from '#lib/server/apps/app-names.js';
import { errMessage } from '#lib/shared/error-message.js';
import { changeProcess, inAppTurn } from '#lib/server/apps/app-turn.js';
import { listApps, type AppRow } from '#lib/server/apps/apps.js';
import { appProcessList } from '#lib/server/apps/app-runtime.js';
import {
	parseDockerSources,
	sourceTag,
	type DockerSource
} from '#lib/server/backup/backup-docker.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { agent } from '#lib/server/agent/client.js';
import { PAUSE_LIMIT_MINUTES } from '#lib/backups.js';
import { onDisk } from '#lib/server/db/durable.js';
import { COMPOSE_LABEL, containerRef } from '#lib/docker.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { listStacks } from '#lib/server/docker/stacks.js';
import { log } from '#lib/server/log.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';
import { fire, resolve } from '#lib/server/notify/events.js';
import {
	appKey,
	containerKey,
	heldStill,
	portKey,
	runsAgain
} from '#lib/server/platform/held-still.js';
import { listSites } from '#lib/server/sites/site-rows.js';
import { say } from '#lib/server/notify/text.js';
import { notThere, AgentError } from '#lib/shared/agent/protocol.js';

/** Nothing stays stopped longer, however slow the repository is. */
const PAUSE_LIMIT_MS = PAUSE_LIMIT_MINUTES * 60_000;

export const appTarget = (row: Pick<AppRow, 'id'>): string => `app:${row.id}`;

export type PauseTargets = { apps: AppRow[]; docker: DockerSource[] };
/** What of the chosen ones exists and is part of this backup. */
export function pauseTargets(
	chosen: readonly string[],
	apps: readonly AppRow[],
	docker: readonly DockerSource[]
): PauseTargets {
	const wanted = new Set(chosen);
	return {
		apps: apps.filter((a) => wanted.has(appTarget(a))),
		docker: docker.filter((s) => wanted.has(sourceTag(s)))
	};
}

type Ended = { seconds: number; cut: boolean; failed: string[] };
type Stopped = SettingValue<'backup_paused'>;
type Deps = { db?: Db; agent?: AgentLike; emit?: (line: string) => void; now?: () => Date };

async function startAgain(held: Stopped, { db = getDb(), agent: a = agent, emit }: Deps) {
	const failed: string[] = [];
	const each = async (name: string, work: () => Promise<unknown>) => {
		try {
			await work();
			runsAgain(name, true);
		} catch (e) {
			runsAgain(name, false);
			// Removed since it was stopped (with its app, or by hand because it would not start):
			// there is nothing to start. Audit 2026-12-23: it stayed on the list for ever, the alert
			// never closed and every later backup that stops apps ended incomplete over it.
			if (notThere(e)) {
				emit?.(`${name} is no longer there: nothing to start again`);
				return;
			}
			failed.push(name);
			log.error({ err: e, name }, 'backup: could not be started again');
			emit?.(`${name} could not be started again: ${errMessage(e)}`);
		}
	};
	// the other way round: what was stopped last is what the others may need
	for (const name of [...held.containers].reverse())
		await each(name, () =>
			a.call(
				'docker.container.action',
				{ id: name, action: 'start', timeoutSec: 30 },
				{ timeoutMs: 120_000 }
			)
		);
	for (const name of held.processes)
		await each(name, async () => {
			await inAppTurn(appOfProcess(name) ?? name, () =>
				changeProcess(a, 'pm2.action', { name, action: 'restart' })
			);
		});
	if (failed.length === 0) {
		deleteSetting('backup_paused', db);
		// (also one an earlier run of the panel told of)
		allRuns(db);
		retry.told = false;
	} else
		setSetting(
			'backup_paused',
			{
				...held,
				containers: held.containers.filter((n) => failed.includes(n)),
				processes: held.processes.filter((n) => failed.includes(n))
			},
			db
		);
	if (failed.length > 0) {
		// a lasting alert, once: the tries after it only say when all runs again
		if (!retry.told)
			fire(
				'backup.restart',
				RESTART_KEY,
				{
					severity: 'critical',
					title: say('backup_restart_failed', { names: failed.join(', ') }),
					body: say('backup_restart_failed_body'),
					data: { names: failed }
				},
				{ db }
			);
		retry.told = true;
		tryAgainLater({ db, agent: a, emit });
	}
	return failed;
}

const RESTART_KEY = 'pause';
const allRuns = (db: Db): unknown =>
	resolve('backup.restart', RESTART_KEY, { title: say('backup_restart_ok') }, { db });
/** Seconds between the tries to start what a backup stopped and could not start again. */
const RETRY_WAITS = [60, 120, 300, 600, 1800, 3600];
export const restartWaitMs = (attempt: number): number =>
	RETRY_WAITS[Math.min(attempt, RETRY_WAITS.length - 1)] * 1000;
const retry: { timer: ReturnType<typeof setTimeout> | null; attempt: number; told: boolean } = {
	timer: null,
	attempt: 0,
	told: false
};
/**
 * Backups that have apps stopped right now. While one runs the later try waits: it would start what
 * the backup stopped on purpose, and the backup's own end tries the left ones anyway.
 */
let pausing = 0;
/** The later try under way: a backup reads the list of what is left only after it. */
let retrying: Promise<unknown> = Promise.resolve();

/**
 * One more try later, then longer and longer apart: a container whose image or disk was missing a
 * moment ago often comes back, and nobody may be looking at the panel for hours.
 */
function tryAgainLater(deps: Deps): void {
	if (retry.timer) return;
	const wait = restartWaitMs(retry.attempt);
	retry.attempt++;
	retry.timer = setTimeout(() => {
		retry.timer = null;
		// a backup has apps stopped: its end tries what is left, and asks for a later try again
		if (pausing > 0) return;
		const held = getSetting('backup_paused', deps.db ?? getDb());
		if (!held) {
			retry.attempt = 0;
			return;
		}
		retrying = startAgain(held, deps)
			.then((failed) => {
				if (failed.length === 0) retry.attempt = 0;
			})
			.catch((err: unknown) => log.error({ err }, 'backup: trying to start again failed'));
	}, wait);
	retry.timer.unref();
}

/**
 * After an app or a container was removed: what a backup stopped and could not start again is
 * tried at once, so that the one that is gone leaves the list and the alert closes with it.
 */
export function retryPausedNow(deps: Deps = {}): Promise<unknown> {
	const held = getSetting('backup_paused', deps.db ?? getDb());
	// a backup has apps stopped right now: its own end tries what is left
	if (!held || pausing > 0) return Promise.resolve();
	retrying = retrying
		.then(() => {
			const now = getSetting('backup_paused', deps.db ?? getDb());
			return now ? startAgain(now, deps) : [];
		})
		.catch((err: unknown) => log.error({ err }, 'backup: trying to start again failed'));
	return retrying;
}

/** Tests: forgets the tries under way. */
export function resetRestartTries(): void {
	pausing = 0;
	retrying = Promise.resolve();
	if (retry.timer) clearTimeout(retry.timer);
	retry.timer = null;
	retry.attempt = 0;
	retry.told = false;
}

/**
 * Stops the chosen apps and the services of the chosen stacks; a database that is dumped keeps
 * running, with nobody left who writes to it. `end` starts them again, once, and says for how many
 * seconds they were away and whether the time limit had ended it before.
 */
export async function pause(
	targets: PauseTargets,
	deps: Deps = {}
): Promise<{ end: () => Promise<Ended>; cut: () => boolean }> {
	const { db = getDb(), agent: a = agent, emit = () => undefined, now = () => new Date() } = deps;
	pausing++;
	await retrying;
	// what an earlier backup could not start again stays on the list: this one's end tries it too
	const left = getSetting('backup_paused', db);
	const held: Stopped = {
		since: now().toISOString(),
		processes: [...(left?.processes ?? [])],
		containers: [...(left?.containers ?? [])]
	};
	// written before each stop: the panel may end at any moment
	const note = () => {
		setSetting('backup_paused', held, db);
		return onDisk(db);
	};
	let ended: Promise<Ended> | null = null;
	let cut = false;
	/** One that had to go on running while it was copied. */
	let ran = false;
	// the stop under way: one that answers after the time limit is undone too, not left stopped
	let stopping: Promise<unknown> = Promise.resolve();
	const end = () =>
		(ended ??= (async () => {
			await stopping.catch(() => undefined);
			let failed: string[];
			try {
				failed = await startAgain(held, { db, agent: a, emit });
			} finally {
				pausing--;
			}
			const seconds = Math.round((now().getTime() - Date.parse(held.since)) / 1000);
			setSetting('backup_downtime', { at: now().toISOString(), seconds }, db);
			emit(`started again after ${seconds} s`);
			return { seconds, cut, failed };
		})());
	const limit = setTimeout(() => {
		cut = true;
		emit(`stopped for ${PAUSE_LIMIT_MINUTES} minutes: started again before the copy was done`);
		void end();
	}, PAUSE_LIMIT_MS);
	limit.unref();
	/** Stops one, unless the limit already started everything again: then nothing more stops. */
	const stopOne = async (
		list: string[],
		name: string,
		keys: readonly string[],
		work: () => Promise<unknown>
	) => {
		if (ended) return;
		list.push(name);
		await note();
		if (ended) return;
		heldStill(name, keys);
		emit(`stop ${name}`);
		stopping = work();
		await stopping;
	};
	try {
		for (const row of targets.apps)
			// what runs is looked at in the turn: a deploy may be starting other processes
			await inAppTurn(row.id, async () => {
				const keys = [appKey(row.id), portKey(row.port)];
				for (const p of await appProcessList(row)) {
					if (p.status !== 'online' || held.processes.includes(p.name)) continue;
					await stopOne(held.processes, p.name, keys, () =>
						changeProcess(a, 'pm2.action', { name: p.name, action: 'stop' })
					);
				}
			});
		if (targets.docker.length > 0) {
			const all = (await a.call('docker.containers', { all: false, managed: false }, SLOW))
				.containers;
			const sites = listSites(db);
			for (const s of targets.docker) {
				const dumped = new Set(s.databases.map((d) => d.containerName));
				for (const c of all) {
					const own = s.kind === 'stack' ? c.labels[COMPOSE_LABEL] === s.name : c.name === s.name;
					if (
						!own ||
						c.state !== 'running' ||
						dumped.has(c.name) ||
						held.containers.includes(c.name)
					)
						continue;
					const keys = [
						containerKey(containerRef(c)),
						...(c.ports ?? []).flatMap((p) => (p.host ? [portKey(p.host)] : [])),
						// (on the server's own network Docker lists no ports: those its sites lead to)
						...(c.hostNetwork ? sites : []).flatMap((s) =>
							s.container === containerRef(c) && s.containerPort ? [portKey(s.containerPort)] : []
						)
					];
					await stopOne(held.containers, c.name, keys, () =>
						a
							.call(
								'docker.container.action',
								{ id: c.name, action: 'stop', timeoutSec: 60, comesBack: true },
								{ timeoutMs: 120_000 }
							)
							.catch((e: unknown) => {
								// its start would be refused: it goes on running and is copied so
								if (!staysUp(e)) throw e;
								held.containers = held.containers.filter((n) => n !== c.name);
								ran = true;
								runsAgain(c.name, true);
								emit(`${c.name} is not stopped, it could not be started again: ${e.message}`);
							})
					);
				}
			}
		}
	} catch (e) {
		clearTimeout(limit);
		await end();
		throw e;
	}
	return {
		end: () => {
			clearTimeout(limit);
			return end();
		},
		/** The time limit started everything again: what is copied from now on is read while it runs. */
		cut: () => cut || ran
	};
}
const SLOW = { timeoutMs: 60_000 };
/** The agent did not stop it, as its start would be refused or Docker would delete it (`--rm`). */
const staysUp = (e: unknown): e is AgentError =>
	e instanceof AgentError &&
	(e.code === 'forbidden' ||
		(e.detail as { reason?: unknown } | undefined)?.reason === 'auto_remove');

/** Panel start: what the last run had stopped and could not start again. */
export async function endInterruptedPause(deps: Deps = {}): Promise<string[]> {
	const held = getSetting('backup_paused', deps.db ?? getDb());
	if (!held) {
		// all runs: an alert that says otherwise is one an earlier version left open
		allRuns(deps.db ?? getDb());
		return [];
	}
	log.warn({ held }, 'backup: the last run ended while apps were stopped; they are started again');
	return startAgain(held, deps);
}

const STARTED_KEY = 'started';
/**
 * Panel start, and before a backup: the databases an earlier run had started for their dump and did
 * not stop again. One that still does not stop stays written down for the next time
 * (before: with the restart rule of their containers they then ran for good). Returns the
 * ones that could not be stopped; those are told, once.
 */
export async function endInterruptedStarts({ db = getDb(), agent: a = agent }: Deps = {}): Promise<
	string[]
> {
	const names = getSetting('backup_started', db);
	const allStopped = () =>
		resolve('backup.restart', STARTED_KEY, { title: say('backup_left_stopped') }, { db });
	if (!names) {
		allStopped();
		return [];
	}
	log.warn({ names }, 'backup: the last run ended with stopped databases started; stopping them');
	const failed: string[] = [];
	const busy: string[] = [];
	const idOf = new Map(listDatabases(db).map((d) => [d.containerName, d.id]));
	for (const name of names) {
		const stop = () =>
			a.call(
				'docker.container.action',
				{ id: name, action: 'stop', timeoutSec: 60 },
				{ timeoutMs: 120_000 }
			);
		const id = idOf.get(name);
		// not under a load or a new version somebody started meanwhile
		await (id === undefined ? stop() : withDatabase(id, stop)).catch((e: unknown) => {
			if (e instanceof DatabaseBusyError) return void busy.push(name);
			if (notThere(e)) return;
			log.error({ err: e, name }, 'backup: a database started for its dump is not stopped');
			failed.push(name);
		});
	}
	// (its owner may have taken one over meanwhile: read anew)
	const now = new Set(getSetting('backup_started', db));
	const left = [...failed, ...busy].filter((n) => now.has(n));
	if (left.length > 0) setSetting('backup_started', left, db);
	else deleteSetting('backup_started', db);
	if (failed.length > 0)
		fire(
			'backup.restart',
			STARTED_KEY,
			{
				severity: 'warning',
				title: say('backup_left_running', { names: failed.join(', ') }),
				body: say('backup_left_running_body'),
				data: { names: failed }
			},
			{ db }
		);
	else if (left.length === 0) allStopped();
	return failed;
}

const dockerChoice = <K extends DockerSource['kind']>(kind: K, name: string) => ({
	target: sourceTag({ kind, name }),
	kind,
	name
});
/** What the last backup found of Docker. */
export function lastSources(db: Db): DockerSource[] {
	const saved = getSetting('docker_sources_enc', db);
	return saved ? parseDockerSources(decryptSecret(saved)).sources : [];
}
/** The panel's single containers as the last backup found them: the page does not ask Docker. */
function knownContainers(db: Db): string[] {
	return lastSources(db)
		.filter((s) => s.kind === 'container')
		.map((s) => s.name);
}

/**
 * The stacks and containers whose database the last backup copied as files while it ran, and
 * which are not stopped for the copy: such a copy may not be consistent. Each with its services.
 */
export function liveCopied(
	chosen: readonly string[],
	db: Db = getDb()
): { name: string; kind: DockerSource['kind']; services: string[] }[] {
	return lastSources(db)
		.filter((s) => (s.live?.length ?? 0) > 0 && !chosen.includes(sourceTag(s)))
		.map((s) => ({ name: s.name, kind: s.kind, services: s.live ?? [] }));
}

/** What can be chosen on the plan page. */
export const pauseChoices = (
	db: Db = getDb(),
	containers: readonly string[] = knownContainers(db)
): { target: string; kind: 'app' | 'stack' | 'container'; name: string }[] => [
	...listApps(db).map((a) => ({ target: appTarget(a), kind: 'app' as const, name: a.name })),
	...listStacks(db).map((s) => dockerChoice('stack', s.name)),
	...containers.map((name) => dockerChoice('container', name))
];
