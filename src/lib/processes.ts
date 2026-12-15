// Process table helpers shared by the page and its tests: column sort and the short command.
export const PROCESS_SORTS = ['pid', 'user', 'cpu', 'mem', 'rss', 'elapsed', 'command'] as const;
export type ProcessSort = (typeof PROCESS_SORTS)[number];
export type SortOrder = 'asc' | 'desc';

export type SortableProcess = {
	pid: number;
	user: string;
	cpuPct: number;
	memPct: number;
	rssBytes: number;
	elapsed: string;
	command: string;
};

/** The agent ranks by cpu or mem; the other columns sort the fetched rows here. */
export const agentSortFor = (sort: ProcessSort): 'cpu' | 'mem' =>
	sort === 'mem' || sort === 'rss' ? 'mem' : 'cpu';

/** Metrics default to descending (biggest first), text columns to ascending. */
export const defaultOrder = (sort: ProcessSort): SortOrder =>
	sort === 'cpu' || sort === 'mem' || sort === 'rss' ? 'desc' : 'asc';

/** ps prints elapsed as [[dd-]hh:]mm:ss; seconds make it comparable. */
export function elapsedSeconds(text: string): number {
	const [days, rest] = text.includes('-') ? text.split('-') : ['0', text];
	const parts = rest.split(':').map(Number);
	while (parts.length < 3) parts.unshift(0);
	const [h, m, s] = parts;
	return Number(days) * 86400 + h * 3600 + m * 60 + s;
}

export function sortProcesses<T extends SortableProcess>(
	rows: readonly T[],
	sort: ProcessSort,
	order: SortOrder
): T[] {
	const dir = order === 'asc' ? 1 : -1;
	const key = (p: T): number | string => {
		switch (sort) {
			case 'pid':
				return p.pid;
			case 'user':
				return p.user;
			case 'cpu':
				return p.cpuPct;
			case 'mem':
				return p.memPct;
			case 'rss':
				return p.rssBytes;
			case 'elapsed':
				return elapsedSeconds(p.elapsed);
			default:
				return p.command.toLowerCase();
		}
	};
	return [...rows].sort((a, b) => {
		const x = key(a);
		const y = key(b);
		const c =
			typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
		return c * dir || a.pid - b.pid;
	});
}

export const COMMAND_PREVIEW = 10;

/** The table shows the first characters only; the full command line opens in a dialog. */
export const shortCommand = (command: string): string =>
	command.length > COMMAND_PREVIEW ? `${command.slice(0, COMMAND_PREVIEW)}…` : command;
