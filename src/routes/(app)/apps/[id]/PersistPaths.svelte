<script lang="ts">
	// Paths the running release holds files of its own for, each with the button that moves them
	// under shared/ ("make persistent"). One list for the overview's warning and for the settings
	// form, which does not take such a path by name.
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		name,
		items,
		ondone
	}: {
		/** The app's name, for the confirmation. */
		name: string;
		items: readonly { path: string; note?: string }[];
		/** The path was moved; called before the page data is fetched again. */
		ondone?: (path: string) => void;
	} = $props();
</script>

<ul class="mt-2 flex flex-col gap-2">
	{#each items as item (item.path)}
		<li class="flex min-w-0 flex-wrap items-center justify-between gap-2">
			<span class="min-w-0 wrap-anywhere">
				<code>{item.path}</code>
				{#if item.note}· {item.note}{/if}
			</span>
			<ConfirmForm
				action={act('persist')}
				fields={{ path: item.path }}
				label={m.apps_writes_persist()}
				title={m.apps_writes_persist_title({ path: item.path })}
				description={m.apps_writes_persist_desc({ path: item.path, name })}
				confirmLabel={m.apps_writes_persist_submit()}
				done={() => {
					ondone?.(item.path);
					return m.apps_writes_persist_done({ path: item.path });
				}}
			/>
		</li>
	{/each}
</ul>
