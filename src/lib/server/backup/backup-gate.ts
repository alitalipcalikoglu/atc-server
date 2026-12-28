// A backup and a restore out of one never run beside each other. A backup taken while a restore
// loads a database or fills a volume read it empty or half full, called that a good part, and could
// become the one kept for the day. Whichever comes second waits.
import { waitWithoutPlace } from '#lib/server/platform/heavy-jobs.js';
import { keyedTurns } from '#lib/server/platform/turns.js';

const turns = keyedTurns();
const KEY = 'backup';

export const besideNoBackup = <T>(
	emit: (line: string) => void,
	signal: AbortSignal,
	work: () => Promise<T>
): Promise<T> =>
	turns.later(KEY, async (take) => {
		const turn = (): Promise<unknown> =>
			Promise.race([
				take(),
				new Promise((done) => signal.addEventListener('abort', done, { once: true }))
			]).then(() => signal.throwIfAborted());
		if (turns.busy(KEY) && !turns.mine(KEY)) {
			emit('waiting: a backup or a restore is under way; this one goes on when it is done');
			await waitWithoutPlace(emit, signal, turn);
		} else await turn();
		return work();
	});
