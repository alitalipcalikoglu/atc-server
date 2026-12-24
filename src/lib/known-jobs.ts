// The jobs whose end a page has loaded its data for, and those a waiting reload is about. Three
// things told a page that a job ended (its window, the job list, the live stream), and each
// loaded the same data again (audit 2026-12-23).

export type KnownJobs = {
	/** The page loaded (or is loading) everything again for this job's end. */
	done(id: string): void;
	isDone(id: string): boolean;
	/** A reload that waits is about this job's end. */
	wait(id: string): void;
	/** The waiting reload ran: its jobs are done. */
	settle(): void;
	/** What waited is covered by something else. */
	dropWaiting(): void;
};

export function createKnownJobs(max = 200): KnownJobs {
	const done = new Set<string>();
	const waiting = new Set<string>();
	const add = (id: string): void => {
		done.add(id);
		// the oldest goes first: a tab left open for weeks keeps a bounded list
		if (done.size > max) done.delete(done.values().next().value as string);
	};
	return {
		done: add,
		isDone: (id) => done.has(id),
		wait: (id) => void waiting.add(id),
		settle() {
			for (const id of waiting) add(id);
			waiting.clear();
		},
		dropWaiting: () => waiting.clear()
	};
}
