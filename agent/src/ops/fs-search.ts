// Looks for files by their name.
import { execLines } from '../exec.ts';
import { defineOp } from './registry.ts';

/**
 * find over `root`: the kernel's own trees (endless, and every read of them costs) and module
 * folders are left out. Each match is `<type> <path>` and every other entry looked at `.`, each
 * ended by a NUL, which no file name holds (a line break it may). Its complaints (folders it may
 * not read) go nowhere.
 */
export const searchCommand = (root: string, pattern: string) => ({
	cmd: 'sh',
	args: [
		'-c',
		'exec find "$@"',
		'search',
		root,
		...['(', '-path', '/proc', '-o', '-path', '/sys', '-o', '-path', '/dev', '-o', '-path', '/run'],
		...['-o', '-name', 'node_modules', ')', '-prune', '-o'],
		...['-iname', pattern, '-printf', '%y %p\\0', '-o', '-printf', '.\\0']
	]
});
/** Entries one search looks at, at most: about a well-filled server's system and sites. */
export const SEARCH_SCAN_MAX = 250_000;
const SEARCH_TIMEOUT_MS = 120_000;
const SEARCH_TYPES: Record<string, 'file' | 'dir' | 'symlink'> = {
	f: 'file',
	d: 'dir',
	l: 'symlink'
};
type SearchMatch = { path: string; type: 'file' | 'dir' | 'symlink' | 'other' };

/**
 * Takes the records of searchCommand one by one; `take` says false once it has enough: one match
 * past the limit, or the most entries one search looks at. The folder itself is not a match.
 */
export function searchCollector(root: string, limit: number, most = SEARCH_SCAN_MAX) {
	const matches: SearchMatch[] = [];
	let seen = 0;
	let truncated = false;
	return {
		take(record: string): boolean {
			if (++seen > most) return !(truncated = true);
			if (record === '.' || record.length <= 2) return true;
			const path = record.slice(2);
			if (path === root) return true;
			if (matches.length >= limit) return !(truncated = true);
			matches.push({ path, type: SEARCH_TYPES[record.charAt(0)] ?? 'other' });
			return true;
		},
		/** The walk ended before its end (out of time): what was found is not all. */
		cut: () => void (truncated = true),
		result: () => ({ matches, truncated })
	};
}

defineOp('fs.search', async ({ path, query, limit }, ctx) => {
	const pattern = `*${query.replace(/[*?[\]\\]/g, '\\$&')}*`;
	const found = searchCollector(path, limit);
	const { cmd, args } = searchCommand(path, pattern);
	const started = Date.now();
	// review: find's complaints (a folder it may not read) went in with the records and came out
	// as matches; they are counted apart, with an exit code that says the walk did not end well
	let complaints = 0;
	const code = await execLines(cmd, args, {
		timeoutMs: SEARCH_TIMEOUT_MS,
		signal: ctx.signal,
		worker: {},
		separator: '\0',
		onLine: (record) => found.take(record),
		onError: () => void complaints++
	});
	ctx.signal.throwIfAborted();
	if (Date.now() - started >= SEARCH_TIMEOUT_MS) found.cut();
	const result = found.result();
	// a walk ended here (enough found, out of time) has an exit code of its own
	return { ...result, incomplete: complaints > 0 || (code !== 0 && !result.truncated) };
});
