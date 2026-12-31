// What `/proc/<pid>/stat` says of a process. Its second field is the name, which may hold spaces and
// brackets: the fields are counted from the bracket that closes it.
import { readFile } from 'node:fs/promises';

/** The fields after the name; the first is the state (field 3 of proc(5)). */
export const fieldsOf = (stat: string): string[] =>
	stat
		.slice(stat.lastIndexOf(')') + 2)
		.trim()
		.split(' ');

export const parentIn = (stat: string): number => Number(fieldsOf(stat)[1]);

/**
 * When a process began, in ticks since the server started: a number is given out again, this never.
 * Null: it is gone.
 */
export async function startOf(pid: number | string, proc = '/proc'): Promise<string | null> {
	const stat = await readFile(`${proc}/${pid}/stat`, 'utf8').catch(() => null);
	return stat === null ? null : (fieldsOf(stat)[19] ?? null);
}
