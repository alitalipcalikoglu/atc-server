// Which opened backups are being read right now. Their folder and the prepared copy of their panel
// database must stay until the last reader is done: the nightly sweep and a deletion ask here.
const users = new Map<number, number>();
const waiting = new Set<() => void>();

export const archiveInUse = (id: number): boolean => users.has(id);

/** Counts one reader; the returned function (once) ends it. */
export function useArchive(id: number): () => void {
	users.set(id, (users.get(id) ?? 0) + 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		const left = users.get(id)! - 1;
		if (left > 0) users.set(id, left);
		else users.delete(id);
		for (const look of [...waiting]) look();
	};
}

/**
 * Waits for the last reader: a page that looks into the backup is done in a moment. False when a
 * restore from it still runs after `ms`.
 */
export function archiveFree(id: number, ms: number): Promise<boolean> {
	if (!archiveInUse(id)) return Promise.resolve(true);
	return new Promise((resolve) => {
		const end = (free: boolean) => {
			clearTimeout(timer);
			waiting.delete(look);
			resolve(free);
		};
		const look = () => {
			if (!archiveInUse(id)) end(true);
		};
		const timer = setTimeout(() => end(false), ms);
		waiting.add(look);
	});
}
