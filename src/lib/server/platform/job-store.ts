// The panel database as the job store (see `jobs.ts`), and the boot step that ends jobs and their
// records left running by a stopped panel.
import { and, desc, eq, lte, ne, notInArray, sql } from 'drizzle-orm';
import { JOB_INTERRUPTED } from '#lib/jobs.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { dbDump, deploy, job, jobLine } from '#lib/server/db/schema.js';
import type { Job, JobStore } from '#lib/server/platform/jobs.js';

/** Finished jobs kept in the database (with their lines); older ones are removed. */
export const KEEP_JOBS = 200;

const toJson = (v: unknown): string | null => {
	if (v === null || v === undefined) return null;
	try {
		return JSON.stringify(v);
	} catch {
		return null;
	}
};
const fromJson = (v: string | null): unknown => {
	if (v === null) return null;
	try {
		return JSON.parse(v) as unknown;
	} catch {
		return null;
	}
};

type JobRow = typeof job.$inferSelect;
const toJob = (r: JobRow, lines: string[] = []): Job => ({
	id: r.id,
	kind: r.kind,
	startedAt: r.startedAt,
	finishedAt: r.finishedAt,
	status: r.status,
	lines,
	dropped: r.dropped,
	result: fromJson(r.result),
	error: r.error,
	notReady: (fromJson(r.notReady) as string[] | null) ?? [],
	warnings: (fromJson(r.warnings) as string[] | null) ?? [],
	cancellable: false
});

export function dbJobStore(db: Db = getDb()): JobStore {
	return {
		insert(j) {
			db.insert(job)
				.values({ id: j.id, kind: j.kind, status: 'running', startedAt: j.startedAt })
				.onConflictDoNothing()
				.run();
		},
		append(id, from, lines, max) {
			db.transaction((tx) => {
				for (const [i, line] of lines.entries())
					tx.insert(jobLine)
						.values({ jobId: id, seq: from + i, line })
						.run();
				const last = from + lines.length - 1;
				if (last >= max)
					tx.delete(jobLine)
						.where(and(eq(jobLine.jobId, id), lte(jobLine.seq, last - max)))
						.run();
			});
		},
		finish(j) {
			const { changes } = db
				.update(job)
				.set({
					status: j.status,
					finishedAt: j.finishedAt,
					error: j.error,
					notReady: j.notReady.length > 0 ? toJson(j.notReady) : null,
					warnings: j.warnings.length > 0 ? toJson(j.warnings) : null,
					result: toJson(j.result),
					dropped: j.dropped
				})
				.where(eq(job.id, j.id))
				.run();
			if (changes === 0) throw new Error('the job has no record');
			prune(db);
		},
		get(id) {
			const row = db.select().from(job).where(eq(job.id, id)).get();
			if (!row) return undefined;
			const lines = db
				.select({ line: jobLine.line })
				.from(jobLine)
				.where(eq(jobLine.jobId, id))
				.orderBy(jobLine.seq)
				.all()
				.map((l) => l.line);
			return toJob(row, lines);
		},
		list(limit) {
			return db
				.select()
				.from(job)
				.orderBy(sql`${job.finishedAt} IS NOT NULL`, desc(job.finishedAt), desc(job.startedAt))
				.limit(limit)
				.all()
				.map((r) => toJob(r));
		}
	};
}

/** Only what has ended counts and goes: a job of many hours is older than hundreds of short ones. */
function prune(db: Db): void {
	const ended = ne(job.status, 'running');
	const keep = db
		.select({ id: job.id })
		.from(job)
		.where(ended)
		// by their end: a job of many hours would go the moment it ended
		.orderBy(desc(job.finishedAt))
		.limit(KEEP_JOBS)
		.all()
		.map((r) => r.id);
	if (keep.length < KEEP_JOBS) return;
	db.delete(job)
		.where(and(ended, notInArray(job.id, keep)))
		.run();
}

/** What a deploy or a dump record says that the panel's end cut. */
export const RUN_CUT = 'interrupted: the panel restarted while it ran';

/**
 * Boot: a job still "running" in the database ran in the panel that stopped; it ends as interrupted,
 * and so do the deploy and dump records it was writing (backup runs: `closeInterruptedRuns`). Nothing is started again: a deploy
 * cut in half is not repeated on its own (queued work is, see `job-queue.ts`).
 */
export function interruptOnBoot(db: Db = getDb(), now = new Date()): number {
	const at = now.toISOString();
	const why = RUN_CUT;
	return db.transaction((tx) => {
		const jobs = tx
			.update(job)
			.set({ status: 'failed', finishedAt: at, error: JOB_INTERRUPTED })
			.where(eq(job.status, 'running'))
			.run().changes;
		tx.update(deploy)
			.set({
				status: 'failed',
				finishedAt: at,
				error: why,
				log: sql`${deploy.log} || ${`\n-- ${why}\n`}`
			})
			.where(eq(deploy.status, 'running'))
			.run();
		tx.update(dbDump)
			.set({ status: 'failed', finishedAt: at, error: why })
			.where(eq(dbDump.status, 'running'))
			.run();
		return jobs;
	});
}
