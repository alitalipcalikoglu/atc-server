<script lang="ts">
	// The file manager in a dialog: browse a folder without leaving the page. With `start` it fetches
	// its own listing; a page that already loaded one passes `data`, `base` and `actionPrefix`.
	import type { ComponentProps } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import FileManager from '#lib/components/files/FileManager.svelte';

	let {
		open = $bindable(false),
		title,
		path,
		description,
		testid,
		onclose,
		...manager
	}: {
		open?: boolean;
		title: string;
		/** The folder the dialog was opened for, shown under the title. */
		path?: string;
		/** Said instead of the folder. */
		description?: string;
		testid: string;
		onclose?: () => void;
	} & ComponentProps<typeof FileManager> = $props();
</script>

<Dialog.Root
	bind:open
	onOpenChange={(v: boolean) => {
		if (!v) onclose?.();
	}}
>
	<Dialog.Content size="lg" phoneFull data-testid={testid}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description class={path ? 'font-mono text-xs wrap-anywhere' : undefined}>
				{path ?? description}
			</Dialog.Description>
		</Dialog.Header>
		<!-- one height for small and large folders: the window does not jump while browsing, and a
		     long folder scrolls inside the list, below its title and tools -->
		<div class="flex h-[70vh] min-w-0 flex-col gap-6">
			<FileManager {...manager} />
		</div>
	</Dialog.Content>
</Dialog.Root>
