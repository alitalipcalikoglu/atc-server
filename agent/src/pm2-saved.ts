// The list pm2 brings its apps back from (`dump.pm2`). pm2 writes it over the old one in place: a
// power cut or a full disk in the middle left half a list, and none of the apps came back. So the
// agent writes it itself, in pm2's own form, whole or not at all.
import { readFile } from 'node:fs/promises';
import { writeDurable } from './os/system-file.ts';

/** What pm2's daemon answers about each process (`getMonitorData`). */
export type Monitored = { pm2_env?: Record<string, unknown> };

/** pm2's own rules (API/Startup.js, `dump`): its modules are left out, and what a start sets anew. */
const NOT_SAVED = ['instances', 'pm_id', 'prev_restart_delay', '_tree_pids'];
export const toSave = (list: readonly Monitored[]): Record<string, unknown>[] =>
	list
		.map((p) => p.pm2_env ?? {})
		.filter((env) => !env.pmx_module)
		.map((env) => Object.fromEntries(Object.entries(env).filter(([k]) => !NOT_SAVED.includes(k))));

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';
/** The list in a file: null when there is no file, `broken` when it does not read. */
async function listIn(path: string): Promise<{ text: string; count: number } | 'broken' | null> {
	try {
		const text = await readFile(path, 'utf8');
		const list: unknown = JSON.parse(text);
		return Array.isArray(list) ? { text, count: list.length } : 'broken';
	} catch (e) {
		return missing(e) ? null : 'broken';
	}
}

const file = (home: string) => `${home}/dump.pm2`;
/** pm2 reads this one when the first does not read. */
const spare = (home: string) => `${file(home)}.bak`;

/** The one before stays as the spare, when it reads. */
export async function saveList(home: string, list: readonly Monitored[]): Promise<void> {
	const text = JSON.stringify(toSave(list), null, 2);
	const before = await listIn(file(home));
	if (before && before !== 'broken') {
		if (before.text === text) return;
		await writeDurable(spare(home), before.text, { mode: 0o600 });
	}
	await writeDurable(file(home), text, { mode: 0o600 });
}

/**
 * How many processes pm2 would bring back. A list that does not read is no empty list: it counts as
 * one, so that nothing is put to rest on the strength of it.
 */
export async function savedCount(home: string): Promise<number> {
	const list = await listIn(file(home));
	if (list && list !== 'broken') return list.count;
	const kept = await listIn(spare(home));
	if (kept && kept !== 'broken') return kept.count;
	return list === null && kept === null ? 0 : 1;
}
