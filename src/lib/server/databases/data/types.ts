// What the data view asks of an engine. Each engine answers with its own client inside its
// container (run.ts): the panel brings no database driver and opens no connection of its own.
import type {
	DataField,
	DataObject,
	ExportFormat,
	QueryResult,
	RowsPage,
	RowsQuery,
	Structure,
	Values
} from '#lib/db-data.js';
import { AgentError } from '#lib/shared/agent/protocol.js';
import type { Command } from '#lib/server/databases/engines/types.js';
import * as m from '#lib/paraglide/messages.js';

/** A command and the text it reads. */
export type Job = Command & { stdin: string };

export type DataSource = {
	objects(): Promise<DataObject[]>;
	structure(object: string): Promise<Structure>;
	rows(object: string, query: RowsQuery): Promise<RowsPage>;
	/** Every value of one row, whole; without a key: the empty fields of a new one. */
	row(object: string, key: string | null): Promise<DataField[]>;
	insert(object: string, values: Values): Promise<void>;
	/**
	 * `was`: the same values as they were shown. One that is another by now ends the change
	 * (`changedMeanwhile`): what an app wrote in the meantime is not written over.
	 */
	update(object: string, key: string, values: Values, was: Values): Promise<void>;
	remove(object: string, key: string): Promise<void>;
	/** One statement; without `write` one that only reads, and the server is told so as well. */
	query(object: string | null, text: string, write: boolean): Promise<QueryResult>;
	/** Writes the rows of `query` to its standard output; null: it has none of this format. */
	exportJob(object: string, query: RowsQuery, format: ExportFormat): Promise<Job | null>;
};

/** Something the person asked for cannot be done; the text is for them. */
export class DataError extends Error {}
export const changedMeanwhile = (): DataError => new DataError(m.db_data_changed_meanwhile());

/**
 * What the logs say of a failure here. Never its text: a server repeats the statement and the
 * values it refuses, and so does an answer that could not be read.
 */
export const recordedError = (err: unknown): string => {
	if (err instanceof DataError) return 'refused by the database or the panel';
	if (err instanceof AgentError) return `agent: ${err.code}`;
	return err instanceof Error ? err.constructor.name : 'unknown';
};
