// The panel database as the job store (see `jobs.ts`), and the boot step that ends jobs and their
// records left running by a stopped panel.
import { and, desc, eq, lte, notInArray, sql } from 'drizzle-orm';
import { JOB_INTERRUPTED } from '#lib/jobs.js';
import { getDb, type Db } from '#lib/server/db/index.js';
import { dbDump, deploy, job, jobLine } from '#lib/server/db/schema.js';
import type { Job, JobStore } from '#lib/server/jobs.js';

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
	cancellable: false
});

export function dbJobStore(db: Db = getDb()): JobStore {
	return {
		insert(j) {
			db.insert(job)
				.values({ id: j.id, kind: j.kind, status: j.status, startedAt: j.startedAt })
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
			db.update(job)
				.set({
					status: j.status,
					finishedAt: j.finishedAt,
					error: j.error,
					result: toJson(j.result),
					dropped: j.dropped
				})
				.where(eq(job.id, j.id))
				.run();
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
				.orderBy(desc(job.startedAt))
				.limit(limit)
				.all()
				.map((r) => toJob(r));
		}
	};
}

function prune(db: Db): void {
	const keep = db
		.select({ id: job.id })
		.from(job)
		.orderBy(desc(job.startedAt))
		.limit(KEEP_JOBS)
		.all()
		.map((r) => r.id);
	if (keep.length < KEEP_JOBS) return;
	db.delete(job).where(notInArray(job.id, keep)).run();
}

/**
 * Boot: a job still "running" in the database ran in the panel that stopped; it ends as interrupted,
 * and so do the deploy and dump records it was writing (backup runs: `closeInterruptedRuns`). Nothing is started again: a deploy
 * cut in half is not repeated on its own (queued work is, see `job-queue.ts`).
 */
/** The app and site deploys the stopped panel was running, read before `interruptOnBoot` closes them. */
export function runningDeploys(
	db: Db = getDb()
): { targetKind: string; targetId: string; releaseDir: string }[] {
	return db
		.select({
			targetKind: deploy.targetKind,
			targetId: deploy.targetId,
			releaseDir: deploy.releaseDir
		})
		.from(deploy)
		.where(eq(deploy.status, 'running'))
		.all()
		.flatMap((d) => (d.releaseDir ? [{ ...d, releaseDir: d.releaseDir }] : []));
}

export function interruptOnBoot(db: Db = getDb(), now = new Date()): number {
	const at = now.toISOString();
	const why = 'interrupted: the panel restarted while it ran';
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
