<script lang="ts">
	// The tool windows of every page, and the addresses that open one (`/?open=files&path=/srv`).
	import { afterNavigate, replaceState } from '$app/navigation';
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { toolWindows } from '#lib/tool-windows.svelte.js';
	import { windowOf, withoutWindow } from '#lib/tool-window-url.js';
	import * as m from '#lib/paraglide/messages.js';

	async function openAsked(): Promise<void> {
		const asked = windowOf(new URL(page.url.href));
		if (!asked) return;
		await tick();
		void replaceState(withoutWindow(new URL(page.url.href)), page.state);
		const opening =
			asked.tool === 'terminal'
				? toolWindows.openTerminal({ cwd: asked.params.get('cwd') ?? undefined })
				: toolWindows.openFiles(asked.params);
		await opening.catch(() => toast.error(m.tool_window_failed()));
	}
	afterNavigate(() => void openAsked());
</script>

{#if toolWindows.files}
	{@const { Dialog, first } = toolWindows.files}
	<Dialog
		bind:open={() => true, (open) => !open && (toolWindows.files = null)}
		title={m.nav_files()}
		description={m.files_desc()}
		testid="files-window"
		start={first.query.path}
		{first}
	/>
{/if}

{#if toolWindows.terminal}
	{@const { Dialog, list, user, cwd } = toolWindows.terminal}
	<Dialog
		bind:open={() => true, (open) => !open && (toolWindows.terminal = null)}
		{list}
		{user}
		{cwd}
	/>
{/if}
