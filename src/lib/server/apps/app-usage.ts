// CPU and memory of every hosted app over time: one sample a minute from pm2 (all processes of
// the app added up), stored through the shared usage history (usage.ts). An app whose memory stays
// close to its restart limit raises a warning before pm2 restarts it.
import { fake } from '#lib/server/fake.js';
import { say } from '#lib/server/notify/text.js';
import { listApps, type AppRow } from '#lib/server/apps/apps.js';
import { appProcesses } from '#lib/server/apps/app-runtime.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { fire, getRules, resolve, resolveMissing } from '#lib/server/notify/events.js';
import { evaluateAppCrashes } from '#lib/server/notify/crashes.js';
import { recentMemory, storeSamples, type Sample } from '#lib/server/host/usage.js';
import { memoryToMb } from '#lib/apps.js';
import { APP_MEMORY_CLEAR_POINTS } from '#lib/notifications.js';

const MINUTE = 60_000;
/** Memory above the rule's share (`appMemoryPercent`) of the limit for this many minutes in a row warns. */
export const MEMORY_WINDOW = 10;

/** The app's restart limit in bytes, or null without one. */
export function memoryLimit(row: Pick<AppRow, 'maxMemory'>): number | null {
	const mb = Number(memoryToMb(row.maxMemory));
	return mb > 0 ? mb * 1024 * 1024 : null;
}

/** Warns while an app's memory stays near its restart limit; clears once it is well below. */
export function evaluateMemory(
	apps: readonly Pick<AppRow, 'id' | 'name' | 'maxMemory'>[],
	db: Db = getDb(),
	now = new Date()
): void {
	const since = new Date(now.getTime() - (MEMORY_WINDOW + 0.5) * MINUTE).toISOString();
	const limited = apps.filter((a) => memoryLimit(a) !== null);
	// with the limit gone (or the app) its alert had nothing left that could close it
	resolveMissing(
		'app.memory',
		limited.map((a) => a.id),
		(id) => say('app_memory_unwatched', { name: apps.find((a) => a.id === id)?.name ?? id }),
		{ db }
	);
	if (limited.length === 0) return;
	const warn = getRules(db).appMemoryPercent;
	// one query for every app with a limit, grouped here
	const memory = recentMemory(
		'app',
		limited.map((a) => a.id),
		since,
		db
	);
	for (const app of limited) {
		const limit = memoryLimit(app) as number;
		const recent = memory.get(app.id) ?? [];
		const latest = recent.at(-1);
		if (latest === undefined) continue;
		const pct = Math.round((latest / limit) * 100);
		if (recent.length >= MEMORY_WINDOW && recent.every((v) => v >= (limit * warn) / 100))
			fire(
				'app.memory',
				app.id,
				{
					severity: 'warning',
					title: say('app_memory_high', { name: app.name, percent: pct }),
					body: say('app_memory_high_body', {
						limit: app.maxMemory ?? '',
						warn,
						minutes: MEMORY_WINDOW
					}),
					data: { app: app.id, percent: pct }
				},
				{ db }
			);
		else if (latest < (limit * (warn - APP_MEMORY_CLEAR_POINTS)) / 100)
			resolve(
				'app.memory',
				app.id,
				{ title: say('app_memory_ok', { name: app.name, percent: pct }) },
				{ db }
			);
	}
}

/** Samples the running apps and checks their memory limits (the minute task in panel/schedules.ts). */
export async function sampleApps(db: Db = getDb(), now = new Date()): Promise<number> {
	const apps = listApps(db);
	if (apps.length === 0) {
		evaluateMemory([], db, now);
		return 0;
	}
	const procs = await appProcesses(apps.map((a) => a.id));
	const samples: Sample[] = [];
	for (const a of apps) {
		const p = procs.get(a.id);
		// (the sums of an app count what runs of it, whatever its worst process does)
		if (p?.pid) samples.push({ target: a.id, cpuPct: p.cpuPct ?? 0, memBytes: p.memoryBytes ?? 0 });
	}
	storeSamples('app', samples, now, db);
	evaluateMemory(apps, db, now);
	// not under the E2E fakes: a fake app that is down must not open an alert in the middle of a test
	if (!fake())
		evaluateAppCrashes(
			apps.map((a) => {
				const p = procs.get(a.id);
				return {
					id: a.id,
					name: a.name,
					status: p?.status ?? null,
					restarts: p?.restarts ?? 0,
					expected: a.processExpected === true && Boolean(a.currentRelease)
				};
			}),
			{ db, now: () => now }
		);
	return samples.length;
}
