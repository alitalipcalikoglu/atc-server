// Pure helpers for the file manager, shared by the pages, the actions and the unit tests.
import { getLocale } from '#lib/paraglide/runtime.js';
import type { FsEntry } from '#lib/shared/agent/ops.js';

export type DialogKind =
	| 'mkdir'
	| 'touch'
	| 'rename'
	| 'copy'
	| 'move'
	| 'delete'
	| 'perms'
	| 'extract'
	| 'compress'
	| 'search';
/** File work that runs as a job the page follows. */
export type FileJob = 'extract' | 'compress' | 'copy' | 'move' | 'delete' | 'perms';
export type ActiveDialog = { kind: DialogKind; entry?: FsEntry } | null;

/** Largest file the text editor opens; bigger ones are download-only (form bodies stay far below the 512 kB body limit). */
export const EDIT_MAX_BYTES = 256 * 1024;
export const PAGE_SIZE = 200;
export const SORT_KEYS = ['name', 'size', 'mtime'] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortOrder = 'asc' | 'desc';
export const ARCHIVE_FORMATS = ['zip', 'tar.gz'] as const;
export type ArchiveFormat = (typeof ARCHIVE_FORMATS)[number];

/** A disk a path picker starts from; `name` is null for the server's own disk. */
export type Place = {
	name: string | null;
	path: string;
	freeBytes: number | null;
	reachable: boolean;
	readOnly: boolean;
};

export type ListQuery = {
	path: string;
	hidden: boolean;
	sort: SortKey;
	order: SortOrder;
	page: number;
};

/** Collapses repeated slashes and drops a trailing one; "" becomes "/". */
export function normalizePath(path: string): string {
	const p = path.replace(/\/{2,}/g, '/');
	return p.length > 1 ? p.replace(/\/$/, '') : p || '/';
}

export function joinPath(dir: string, name: string): string {
	return dir === '/' ? `/${name}` : `${dir}/${name}`;
}

export function parentPath(path: string): string {
	const i = path.lastIndexOf('/');
	return i <= 0 ? '/' : path.slice(0, i);
}

export function baseName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

/** A path kept inside `root`: anything that is not the root or below it becomes the root. */
export function confinePath(root: string, path: string): string {
	const r = normalizePath(root);
	const p = normalizePath(path);
	if (r === '/') return p;
	return p === r || p.startsWith(`${r}/`) ? p : r;
}

/** The files of a release worth a shortcut: dependencies, environment and the pm2 ecosystem. */
export const CONFIG_FILE_NAMES = [
	'package.json',
	'.env',
	'ecosystem.config.cjs',
	'ecosystem.config.js',
	'ecosystem.config.json'
] as const;

export type Crumb = { name: string; path: string };

export function breadcrumbs(path: string): Crumb[] {
	const crumbs: Crumb[] = [{ name: '/', path: '/' }];
	let acc = '';
	for (const part of path.split('/').filter(Boolean)) {
		acc += `/${part}`;
		crumbs.push({ name: part, path: acc });
	}
	return crumbs;
}

/** Breadcrumbs that start at `root` (shown by its own name) instead of "/". */
export function breadcrumbsFrom(root: string, path: string): Crumb[] {
	const r = normalizePath(root);
	if (r === '/') return breadcrumbs(path);
	const crumbs: Crumb[] = [{ name: baseName(r), path: r }];
	let acc = r;
	for (const part of confinePath(r, path).slice(r.length).split('/').filter(Boolean)) {
		acc += `/${part}`;
		crumbs.push({ name: part, path: acc });
	}
	return crumbs;
}

/** "rwxr-xr-x", with s/S and t/T for setuid, setgid and the sticky bit. */
export function formatMode(mode: number): string {
	const chars = 'rwxrwxrwx';
	let out = '';
	for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? chars[i] : '-';
	const special = (at: number, bit: number, on: string): void => {
		if (!(mode & bit)) return;
		out = out.slice(0, at) + (out[at] === 'x' ? on : on.toUpperCase()) + out.slice(at + 1);
	};
	special(2, 0o4000, 's');
	special(5, 0o2000, 's');
	special(8, 0o1000, 't');
	return out;
}

export const formatOctal = (mode: number): string => (mode & 0o7777).toString(8).padStart(3, '0');

/** "755" or "0644" to a number; null when it is not a 3 to 4 digit octal. */
export function parseOctal(text: string): number | null {
	return /^[0-7]{3,4}$/.test(text.trim()) ? parseInt(text.trim(), 8) : null;
}

export type ArchiveKind = 'zip' | 'tar.gz' | 'tar';

export function archiveKind(name: string): ArchiveKind | null {
	const n = name.toLowerCase();
	if (n.endsWith('.zip')) return 'zip';
	if (n.endsWith('.tar.gz') || n.endsWith('.tgz')) return 'tar.gz';
	if (n.endsWith('.tar')) return 'tar';
	return null;
}

/** File name without its archive extension ("a.tar.gz" -> "a"). */
export function archiveBase(name: string): string {
	return name.replace(/\.(zip|tar\.gz|tgz|tar)$/i, '') || name;
}

/** File name without its last extension ("notes.txt" -> "notes", ".env" stays). */
export function stripExtension(name: string): string {
	const i = name.lastIndexOf('.');
	return i > 0 ? name.slice(0, i) : name;
}

export function isImageName(name: string): boolean {
	return /\.(png|jpe?g|gif|webp|svg)$/i.test(name);
}

type Sortable = { name: string; type: string; size: number; mtime: string };

/** Directories first, then by the chosen key; ties fall back to the name. */
export function sortEntries<T extends Sortable>(
	entries: readonly T[],
	sort: SortKey,
	order: SortOrder
): T[] {
	const dir = order === 'asc' ? 1 : -1;
	const byName = (a: T, b: T): number => a.name.localeCompare(b.name);
	return [...entries].sort((a, b) => {
		const aDir = a.type === 'dir';
		if (aDir !== (b.type === 'dir')) return aDir ? -1 : 1;
		const diff =
			sort === 'size' ? a.size - b.size : sort === 'mtime' ? a.mtime.localeCompare(b.mtime) : 0;
		return (sort === 'name' ? byName(a, b) * dir : diff * dir) || byName(a, b);
	});
}

/** Link to a folder listing; defaults are left out of the query. */
/** The listing URL: on the Files page by default, or on another page (`base`) that embeds it. */
export function filesHref(
	path: string,
	opts: Partial<Omit<ListQuery, 'path'>> = {},
	base = '/files'
): string {
	const q = new URLSearchParams();
	if (path !== '/') q.set('path', path);
	if (opts.hidden === false) q.set('hidden', '0');
	if (opts.sort && opts.sort !== 'name') q.set('sort', opts.sort);
	if (opts.order === 'desc') q.set('order', 'desc');
	if (opts.page && opts.page > 1) q.set('page', String(opts.page));
	const s = q.toString();
	return s ? `${base}${base.includes('?') ? '&' : '?'}${s}` : base;
}

/** The editor; `back` is the listing it returns to when that is not the Files page. */
export const editHref = (path: string, back?: string): string =>
	`/files/edit?path=${encodeURIComponent(path)}${back ? `&back=${encodeURIComponent(back)}` : ''}`;

/** A `back` query value is only ever a path of this panel: absolute, single slash, no scheme. */
export const BACK_RE = /^\/(?!\/)[^\s]{0,500}$/;
export const downloadHref = (path: string, inline = false): string =>
	`/api/files/download?path=${encodeURIComponent(path)}${inline ? '&inline=1' : ''}`;

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	['year', 31_536_000],
	['month', 2_592_000],
	['day', 86_400],
	['hour', 3600],
	['minute', 60],
	['second', 1]
];

/** "3 minutes ago" in the UI language. */
export function relativeTime(iso: string, now: number): string {
	const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
	const [unit, size] = UNITS.find(([, s]) => Math.abs(seconds) >= s) ?? UNITS[UNITS.length - 1];
	return new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' }).format(
		Math.round(seconds / size),
		unit
	);
}

export const uploadHref = (path: string, size: number, overwrite: boolean): string =>
	`/api/files/upload?path=${encodeURIComponent(path)}&size=${size}${overwrite ? '&overwrite=1' : ''}`;
