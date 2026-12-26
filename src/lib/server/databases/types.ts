// What the parts of the managed databases share: their rows and one command run in a container.
import { database, dbDump } from '#lib/server/db/schema.js';

export type DatabaseRow = typeof database.$inferSelect;
export type DumpRow = typeof dbDump.$inferSelect;
export type Engine = DatabaseRow['engine'];

/** Why the panel took a dump by itself; such a dump has it in front of its file name. */
export type AutoDump = 'deploy' | 'load';

/** One command run inside the container of a database; `or` is tried when it fails. */
export type DbStep = {
	cmd: string[];
	env: string[];
	label: string;
	or?: { cmd: string[]; env: string[] };
};
