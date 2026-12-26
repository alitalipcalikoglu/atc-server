// The search, the terminal and the file manager, opened from the menu or from anything that names a folder.
// A window's code and data are fetched before it appears, so it opens at its final size.
import { track } from '#lib/loading.svelte.js';
import { href } from '#lib/href.js';
import type { TerminalList } from '#lib/terminal-list.js';
import type TerminalDialog from '#lib/components/terminal/TerminalDialog.svelte';
import type FilesDialog from '#lib/components/files/FilesDialog.svelte';
import type SearchDialog from '#lib/components/search/SearchDialog.svelte';
import type { FileListData } from '#lib/server/host/files-view.js';

/** What a tool needs from the server; without a valid sign-in the sign-in page leads back to it. */
async function read<T>(url: string, back: string): Promise<T> {
	const res = await fetch(url);
	if (res.status === 401 || res.status === 403) location.assign(href(back));
	if (!res.ok) throw new Error(String(res.status));
	return (await res.json()) as T;
}

export const terminalList = (): Promise<TerminalList> =>
	read<TerminalList>('/api/terminal/sessions', '/terminal');

class ToolWindows {
	terminal = $state.raw<{
		Dialog: typeof TerminalDialog;
		list: TerminalList;
		user?: string;
		cwd?: string;
	} | null>(null);
	files = $state.raw<{ Dialog: typeof FilesDialog; first: FileListData } | null>(null);

	search = $state.raw<{ Dialog: typeof SearchDialog } | null>(null);

	/** The search over pages, sites, apps, containers and databases (Ctrl+K). */
	async openSearch(): Promise<void> {
		const { default: Dialog } = await track(import('#lib/components/search/SearchDialog.svelte'));
		this.search = { Dialog };
	}

	/** A shell of `user` in `cwd`; without them the newest shell left open goes on. */
	async openTerminal(target: { user?: string; cwd?: string } = {}): Promise<void> {
		const [{ default: Dialog }, list] = await track(
			Promise.all([import('#lib/components/terminal/TerminalDialog.svelte'), terminalList()])
		);
		this.terminal = { Dialog, list, ...target };
	}

	/** The file manager; `params` as in the address of a listing. */
	async openFiles(params = new URLSearchParams()): Promise<void> {
		const [{ default: Dialog }, first] = await track(
			Promise.all([
				import('#lib/components/files/FilesDialog.svelte'),
				read<FileListData>(`/api/files/view?${params}`, `/files?${params}`)
			])
		);
		this.files = { Dialog, first };
	}
}

export const toolWindows = new ToolWindows();
