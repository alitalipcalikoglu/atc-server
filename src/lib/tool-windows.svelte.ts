// The search, the terminal, the file manager and the other servers, opened from the menu or from anything that names a folder.
// A window's code and data are fetched before it appears, so it opens at its final size.
import { tick } from 'svelte';
import type { Replies } from '#lib/api-replies.js';
import { getJson, ReplyError } from '#lib/get-json.js';
import { track } from '#lib/loading.svelte.js';
import { href } from '#lib/href.js';
import type { TerminalList } from '#lib/terminal-list.js';
import type TerminalDialog from '#lib/components/terminal/TerminalDialog.svelte';
import type FilesDialog from '#lib/components/files/FilesDialog.svelte';
import type ServersDialog from '#lib/components/servers/ServersDialog.svelte';
import type { ServerView } from '#lib/servers.js';
import type SearchDialog from '#lib/components/search/SearchDialog.svelte';
import type { FileListData } from '#lib/server/host/files-view.js';

/** What a tool needs from the server; without a valid sign-in the sign-in page leads back to it. */
async function read<T>(url: string, back: string): Promise<T> {
	try {
		return await getJson<T>(url, { quiet: true });
	} catch (e) {
		if (e instanceof ReplyError && [401, 403].includes(e.status)) location.assign(href(back));
		throw e;
	}
}

export const terminalList = (): Promise<TerminalList> =>
	read<Replies['terminal/sessions']>('/api/terminal/sessions', '/terminal');

class ToolWindows {
	/** What had the focus when a window was asked for: it gets it back. */
	private from: Element | null = null;

	terminal = $state.raw<{
		Dialog: typeof TerminalDialog;
		list: TerminalList;
		user?: string;
		cwd?: string;
	} | null>(null);
	files = $state.raw<{ Dialog: typeof FilesDialog; first: FileListData } | null>(null);

	search = $state.raw<{ Dialog: typeof SearchDialog } | null>(null);

	servers = $state.raw<{ Dialog: typeof ServersDialog; first: readonly ServerView[] } | null>(null);

	/** The other servers: how they are, and the way to their panels. */
	async openServers(): Promise<void> {
		this.from = document.activeElement;
		const [{ default: Dialog }, { servers }] = await track(
			Promise.all([
				import('#lib/components/servers/ServersDialog.svelte'),
				read<Replies['servers']>('/api/servers', '/servers')
			])
		);
		this.servers = { Dialog, first: servers };
	}

	/** The search over pages, sites, apps, containers and databases (Ctrl+K). */
	async openSearch(): Promise<void> {
		this.from = document.activeElement;
		const { default: Dialog } = await track(import('#lib/components/search/SearchDialog.svelte'));
		this.search = { Dialog };
	}

	/** A shell of `user` in `cwd`; without them the newest shell left open goes on. */
	async openTerminal(target: { user?: string; cwd?: string } = {}): Promise<void> {
		this.from = document.activeElement;
		const [{ default: Dialog }, list] = await track(
			Promise.all([import('#lib/components/terminal/TerminalDialog.svelte'), terminalList()])
		);
		this.terminal = { Dialog, list, ...target };
	}

	/** The file manager; `params` as in the address of a listing. */
	async openFiles(params = new URLSearchParams()): Promise<void> {
		this.from = document.activeElement;
		const [{ default: Dialog }, first] = await track(
			Promise.all([
				import('#lib/components/files/FilesDialog.svelte'),
				read<FileListData>(`/api/files/view?${params}`, `/files?${params}`)
			])
		);
		this.files = { Dialog, first };
	}

	/**
	 * Closes a window and gives the focus back. A window that comes with its open state has no button
	 * of its own to return to, and its first field takes the focus before anybody notes who had it:
	 * the focus fell to the top of the page, fourteen links away from where the reader was.
	 */
	async close(tool: 'search' | 'files' | 'terminal' | 'servers'): Promise<void> {
		const { from } = this;
		this[tool] = null;
		await tick();
		if (document.activeElement === document.body && from instanceof HTMLElement && from.isConnected)
			from.focus({ preventScroll: true });
	}
}

export const toolWindows = new ToolWindows();
