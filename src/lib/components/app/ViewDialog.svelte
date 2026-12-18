<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { DialogSize } from '#lib/dialog-size.js';
	import * as m from '#lib/paraglide/messages.js';

	// A dialog that only shows something (notes, details) and closes: no form, one Close button.
	let {
		open = $bindable(false),
		title,
		description,
		size = 'md',
		testid,
		children
	}: {
		open?: boolean;
		title: string;
		description?: string;
		size?: DialogSize;
		testid?: string;
		children: Snippet;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content {size} class="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-testid={testid}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
		</Dialog.Header>
		{@render children()}
		<div class="flex justify-end">
			<Dialog.Close>
				{#snippet child({ props })}
					<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
				{/snippet}
			</Dialog.Close>
		</div>
	</Dialog.Content>
</Dialog.Root>
