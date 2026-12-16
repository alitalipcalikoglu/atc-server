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
		testid,
		onclose,
		...manager
	}: {
		open?: boolean;
		title: string;
		/** The folder the dialog was opened for, shown under the title. */
		path: string;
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
	<Dialog.Content size="lg" class="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid={testid}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description class="font-mono text-xs break-all">{path}</Dialog.Description>
		</Dialog.Header>
		<FileManager {...manager} />
	</Dialog.Content>
</Dialog.Root>
