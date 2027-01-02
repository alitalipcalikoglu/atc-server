// Where a database that can go back to any moment keeps its log of changes and its copies:
// `<REWIND_DIR>/<id>/log/<volume>` and `<REWIND_DIR>/<id>/base`.
import type { AgentLike } from '#lib/server/agent/client.js';
import type { DatabaseRow } from '#lib/server/databases/types.js';
import { REWIND_DIR } from '#lib/shared/paths.js';

type Of = Pick<DatabaseRow, 'id' | 'volume'>;
export const rewindFolder = (id: string): string => `${REWIND_DIR}/${id}`;
/** One folder for each volume: a log goes with the data it was written for and no other. */
export const logFolder = ({ id, volume }: Of): string => `${rewindFolder(id)}/log/${volume}`;
export const baseFolder = (id: string): string => `${rewindFolder(id)}/base`;

/**
 * The account of the server in the container has another number in every image, so the folder of the
 * log is open to all; those above it let nobody of this server in.
 */
export async function makeLogFolder(a: Pick<AgentLike, 'call'>, row: Of): Promise<void> {
	for (const [path, mode] of [
		[REWIND_DIR, 0o700],
		[rewindFolder(row.id), 0o700],
		[baseFolder(row.id), 0o700],
		[logFolder(row), 0o777]
	] as const)
		await a.call('fs.mkdir', { path, mode }, { timeoutMs: 20_000 });
}
