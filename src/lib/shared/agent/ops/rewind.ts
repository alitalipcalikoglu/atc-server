// The log of changes of a database, from which it is put back to a chosen moment.
import { z } from 'zod';
import { REWIND_DIR } from '../../paths.ts';
import { absPath, dockerName, nonNeg } from './schemas.ts';

/** One folder of logs: `<REWIND_DIR>/<database>/log/<volume>`. */
const logs = absPath.refine((p) => p.startsWith(`${REWIND_DIR}/`) && !p.includes('/../'));
/** A piece of PostgreSQL's log as its server packs it away: timeline, number, number. */
export const WAL_PIECE = /^[0-9A-F]{24}\.gz$/;
export const WAL_HISTORY = /^[0-9A-F]{8}\.history\.gz$/;
/** The most pieces one answer names; the next question goes on behind them. */
export const WAL_LIST_MAX = 500;
/** How long a database may go on without a new lease at most (`docker.fence`). */
export const FENCE_MAX_SEC = 3600;

const binlog = z.string().regex(/^binlog\.\d{6,10}$/);

export const rewindOps = {
	'rewind.binlogEnd': {
		// Where a replay of MySQL's binary logs ends: behind the last change until `until` (seconds
		// since 1970); the head of `from` when there is none.
		params: z
			.object({
				folder: logs,
				from: binlog,
				until: nonNeg
			})
			.strict(),
		result: z.object({ file: binlog, position: nonNeg })
	},
	'rewind.pieces': {
		// The pieces of PostgreSQL's log behind `after`, in their order, for a copy of the database on
		// another server; without `after` those written since `since` (seconds since 1970).
		params: z
			.object({ folder: logs, after: z.string().regex(WAL_PIECE).nullable(), since: nonNeg })
			.strict(),
		result: z.object({
			pieces: z.array(z.object({ name: z.string(), size: nonNeg })).max(WAL_LIST_MAX),
			/** The histories of its timelines: a few bytes each, all of them every time. */
			histories: z.array(z.object({ name: z.string(), size: nonNeg })),
			/** There are more than were named. */
			more: z.boolean(),
			/** `after` is not there any more: what came right behind it may be gone as well. */
			gap: z.boolean()
		})
	},
	'docker.fence': {
		// Stops a container after `seconds`, by a timer of systemd that runs without the panel and the
		// agent; asked again it starts over. Null: takes the timer away.
		params: z
			.object({ name: dockerName, seconds: z.number().min(1).max(FENCE_MAX_SEC).nullable() })
			.strict(),
		result: z.object({ ok: z.literal(true) })
	}
} as const;
