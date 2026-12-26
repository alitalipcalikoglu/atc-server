// What a file manager shows and how it gets it. On a page the listing is page data, and its links are
// page navigations. In a window (`start`) it is fetched from /api/files/view and browsed in place.
import { goto, invalidate } from '$app/navigation';
import type { Replies } from '#lib/api-replies.js';
import { filesHref } from '#lib/files.js';
import { getJson } from '#lib/get-json.js';
import { href } from '#lib/href.js';
import { Latest } from '#lib/latest.js';
import { bustCaches } from '#lib/bust-caches.js';
import { REFRESH, type RefreshScope } from '#lib/refresh.js';

type FileListData = Replies['files/view'];

const placeholder = (path: string): FileListData => ({
	query: { path, hidden: false, sort: 'name', order: 'asc', page: 1 },
	root: '/',
	socketPath: '',
	agentDown: false,
	loadError: null,
	dir: null,
	total: 0,
	entries: [],
	serverNow: new Date(0).toISOString(),
	sorted: true
});

const searchOf = (path: string): string => {
	const i = path.indexOf('?');
	return i >= 0 ? path.slice(i) : '';
};

type Source = {
	/** The listing the page loaded; read again whenever it changes. */
	page: () => FileListData | undefined;
	/** The page the listing lives on. */
	base: string;
	/** Page data that holds the listing. */
	scope: () => RefreshScope | undefined;
	/** In a window: the folder it opens, and the first listing when it was fetched before. */
	start?: string;
	first?: FileListData;
};

export class FileListing {
	/** Shown in a window: fetched and browsed in place. Fixed when the manager mounts. */
	readonly embedded: boolean;
	loading = $state(false);
	readonly #source: Source;
	#fetched = $state.raw<FileListData | null>(null);
	/** The folder asked for last is the one shown (`Latest`), the same folder asked twice too. */
	readonly #asked = new Latest();
	#search = '';

	constructor(source: Source) {
		this.#source = source;
		this.embedded = source.start !== undefined;
		this.#fetched = source.first ?? null;
		// nothing to show until the first listing arrives, so it starts as loading (an empty folder
		// must not flash before the real one)
		this.loading = this.embedded && !source.first;
	}

	get data(): FileListData {
		const given = this.embedded ? this.#fetched : this.#source.page();
		return given ?? placeholder(this.#source.start ?? '/');
	}

	/** In a window: the first listing, unless it came with it. */
	open(): void {
		const { start, first, base } = this.#source;
		if (start === undefined) return;
		const here = searchOf(filesHref(start, first?.query ?? {}, base));
		if (first) this.#search = here;
		else void this.#load(here);
	}

	async #load(search: string): Promise<void> {
		this.#search = search;
		this.loading = true;
		try {
			const got = await this.#asked.run((signal) =>
				getJson<FileListData>(`/api/files/view${search}`, { signal })
			);
			if (got) this.#fetched = got.value;
		} catch {
			this.#fetched = {
				...placeholder(this.#source.start ?? '/'),
				loadError: { code: 'fetch', message: '' }
			};
		} finally {
			if (!this.#asked.busy) this.loading = false;
		}
	}

	/** Something in the folder changed: sizes and times, or what is in it. */
	async changed(): Promise<void> {
		if (this.embedded) return this.#load(this.#search);
		const scope = this.#source.scope();
		if (scope) await invalidate(REFRESH[scope]);
	}

	/** The refresh button of a window: past the caches of the server. */
	async refresh(): Promise<void> {
		await bustCaches('files');
		await this.#load(this.#search);
	}

	/** Follows a listing link: in place in a window, as a page navigation otherwise. */
	navigate(path: string): void {
		if (this.embedded) void this.#load(searchOf(path));
		else void goto(href(path));
	}

	/**
	 * In a window the clicks on listing links (breadcrumb, folders, sort, pager) browse in place; the
	 * editor and download links still leave the page.
	 */
	readonly intercept = (e: MouseEvent): void => {
		if (!this.embedded || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
		const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
		if (!a) return;
		// (an anchor knows the parts of its own address)
		if (a.origin !== location.origin || a.pathname !== href(this.#source.base)) return;
		e.preventDefault();
		void this.#load(a.search);
	};
}
