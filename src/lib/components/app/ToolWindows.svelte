<script lang="ts">
	// The tool windows of every page, and the addresses that open one (`/?open=files&path=/srv`).
	import { afterNavigate, replaceState } from '$app/navigation';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { toast } from '#lib/toast.js';
	import { toolWindows } from '#lib/tool-windows.svelte.js';
	import { windowOf, withoutWindow } from '#lib/tool-window-url.js';
	import { mayChange } from '#lib/may-change.js';
	import { GONE } from '#lib/gone.js';
	import * as m from '#lib/paraglide/messages.js';

	async function openAsked(): Promise<void> {
		const asked = windowOf(new URL(page.url.href));
		// a read-only account has the window of the servers alone
		if (!asked || (asked.tool !== 'servers' && !mayChange())) return;
		await tick();
		void replaceState(withoutWindow(new URL(page.url.href)), page.state);
		const opening =
			asked.tool === 'terminal'
				? toolWindows.openTerminal({ cwd: asked.params.get('cwd') ?? undefined })
				: asked.tool === 'files'
					? toolWindows.openFiles(asked.params)
					: toolWindows.openServers();
		await opening.catch(() => toast.error(m.tool_window_failed()));
	}
	/**
	 * A link to a record that is not there any more ends on its list. Not said when the page itself
	 * leaves (`goto`): who has just deleted the record knows.
	 */
	async function sayGone(type: string): Promise<void> {
		if (!page.url.searchParams.has(GONE)) return;
		await tick();
		const url = new URL(page.url.href);
		url.searchParams.delete(GONE);
		void replaceState(url, page.state);
		if (type !== 'goto') toast.info(m.record_gone());
	}
	afterNavigate((nav) => {
		void openAsked();
		void sayGone(nav.type);
	});

	/** Ctrl+K (⌘K) searches, unless a window is open: its text or its shell would be left behind. */
	function onkeydown(e: KeyboardEvent): void {
		if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
		if (
			!mayChange() ||
			e.defaultPrevented ||
			document.querySelector('[role="dialog"],[role="alertdialog"]')
		)
			return;
		// a shell on the page uses the key itself
		if (e.target instanceof Element && e.target.closest('.xterm')) return;
		e.preventDefault();
		toolWindows.openSearch().catch(() => toast.error(m.tool_window_failed()));
	}
</script>

<svelte:window {onkeydown} />

{#if toolWindows.search}
	{@const { Dialog } = toolWindows.search}
	<Dialog bind:open={() => true, (open) => !open && void toolWindows.close('search')} />
{/if}

{#if toolWindows.files}
	{@const { Dialog, first } = toolWindows.files}
	<Dialog
		bind:open={() => true, (open) => !open && void toolWindows.close('files')}
		title={m.nav_files()}
		description={m.files_desc()}
		testid="files-window"
		start={first.query.path}
		{first}
	/>
{/if}

{#if toolWindows.servers}
	{@const { Dialog, first } = toolWindows.servers}
	<Dialog bind:open={() => true, (open) => !open && void toolWindows.close('servers')} {first} />
{/if}

{#if toolWindows.terminal}
	{@const { Dialog, list, user, cwd } = toolWindows.terminal}
	<Dialog
		bind:open={() => true, (open) => !open && void toolWindows.close('terminal')}
		{list}
		{user}
		{cwd}
	/>
{/if}
