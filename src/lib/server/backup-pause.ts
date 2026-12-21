// The short stop during a backup, for the apps and stacks the admin chose. Files and databases that
// are copied one after the other while an app writes to both may not fit together; with the app
// stopped they are of one moment. What was stopped is written down first, so a panel that ends in the
// middle starts it again at its next start.
import { listApps, type AppRow } from '#lib/server/apps.js';
import { appProcessList, fakeSetProcess } from '#lib/server/app-runtime.js';
import { sourceTag, type DockerSource } from '#lib/server/backup-docker.js';
import type { AgentLike } from '#lib/server/agent/client.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { agent } from '#lib/server/agent/client.js';
import { PAUSE_LIMIT_MINUTES } from '#lib/backups.js';
import { onDisk } from '#lib/server/db/durable.js';
import { COMPOSE_LABEL } from '#lib/docker.js';
import { decryptSecret } from '#lib/server/crypto.js';
import { listStacks } from '#lib/server/stacks.js';
import { log } from '#lib/server/log.js';
import { deleteSetting, getSetting, setSetting, type SettingValue } from '#lib/server/settings.js';

const fake = () => process.env.ATC_E2E_FAKE_STATS === '1';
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
		} catch (e) {
			failed.push(name);
			log.error({ err: e, name }, 'backup: could not be started again');
			emit?.(`${name} could not be started again: ${e instanceof Error ? e.message : String(e)}`);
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
			if (fake()) return fakeSetProcess(name, 'online');
			await a.call('pm2.action', { name, action: 'restart' }, { timeoutMs: 60_000 });
		});
	if (failed.length === 0) deleteSetting('backup_paused', db);
	else
		setSetting(
			'backup_paused',
			{
				...held,
				containers: held.containers.filter((n) => failed.includes(n)),
				processes: held.processes.filter((n) => failed.includes(n))
			},
			db
		);
	return failed;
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
	const held: Stopped = { since: now().toISOString(), processes: [], containers: [] };
	// written before each stop: the panel may end at any moment
	const note = () => {
		setSetting('backup_paused', held, db);
		return onDisk(db);
	};
	let ended: Promise<Ended> | null = null;
	let cut = false;
	// the stop under way: one that answers after the time limit is undone too, not left stopped
	let stopping: Promise<unknown> = Promise.resolve();
	const end = () =>
		(ended ??= (async () => {
			await stopping.catch(() => undefined);
			const failed = await startAgain(held, { db, agent: a, emit });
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
	const stopOne = async (list: string[], name: string, work: () => Promise<unknown>) => {
		if (ended) return;
		list.push(name);
		await note();
		if (ended) return;
		emit(`stop ${name}`);
		stopping = work();
		await stopping;
	};
	try {
		for (const row of targets.apps)
			for (const p of await appProcessList(row)) {
				if (p.status !== 'online' || held.processes.includes(p.name)) continue;
				await stopOne(held.processes, p.name, async () => {
					if (fake()) fakeSetProcess(p.name, 'stopped');
					else await a.call('pm2.action', { name: p.name, action: 'stop' }, { timeoutMs: 60_000 });
				});
			}
		if (targets.docker.length > 0 && !fake()) {
			const all = (await a.call('docker.containers', { all: false, managed: false }, SLOW))
				.containers;
			for (const s of targets.docker) {
				const dumped = new Set(s.databases.map((d) => d.containerName));
				for (const c of all) {
					const own = s.kind === 'stack' ? c.labels[COMPOSE_LABEL] === s.name : c.name === s.name;
					if (!own || c.state !== 'running' || dumped.has(c.name)) continue;
					await stopOne(held.containers, c.name, () =>
						a.call(
							'docker.container.action',
							{ id: c.name, action: 'stop', timeoutSec: 60 },
							{ timeoutMs: 120_000 }
						)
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
		cut: () => cut
	};
}
const SLOW = { timeoutMs: 60_000 };

/** Panel start: what the last run had stopped and could not start again. */
export async function endInterruptedPause(deps: Deps = {}): Promise<string[]> {
	const held = getSetting('backup_paused', deps.db ?? getDb());
	if (!held) return [];
	log.warn({ held }, 'backup: the last run ended while apps were stopped; they are started again');
	return startAgain(held, deps);
}

const dockerChoice = <K extends DockerSource['kind']>(kind: K, name: string) => ({
	target: sourceTag({ kind, name }),
	kind,
	name
});
/** The panel's single containers as the last backup found them: the page does not ask Docker. */
function knownContainers(db: Db): string[] {
	const saved = getSetting('docker_sources_enc', db);
	if (!saved) return [];
	return (JSON.parse(decryptSecret(saved)) as DockerSource[])
		.filter((s) => s.kind === 'container')
		.map((s) => s.name);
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
