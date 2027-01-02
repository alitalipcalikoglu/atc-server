// The log of changes of a database, from which it is put back to a chosen moment.
import { z } from 'zod';
import { REWIND_DIR } from '../../paths.ts';
import { absPath, nonNeg } from './schemas.ts';

const binlog = z.string().regex(/^binlog\.\d{6,10}$/);

export const rewindOps = {
	'rewind.binlogEnd': {
		// Where a replay of MySQL's binary logs ends: behind the last change until `until` (seconds
		// since 1970); the head of `from` when there is none.
		params: z
			.object({
				/** One folder of logs: `<REWIND_DIR>/<database>/log/<volume>`. */
				folder: absPath.refine((p) => p.startsWith(`${REWIND_DIR}/`) && !p.includes('/../')),
				from: binlog,
				until: nonNeg
			})
			.strict(),
		result: z.object({ file: binlog, position: nonNeg })
	}
} as const;
