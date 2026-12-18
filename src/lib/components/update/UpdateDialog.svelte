<script lang="ts">
	// The window of a panel update. Closing it does not stop anything: the run goes on in the
	// background and the job tray shows it (with this same progress) until it ends.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import UpdateProgress from '#lib/components/update/UpdateProgress.svelte';
	import { jobsTray } from '#lib/jobs-tray.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		updateId = $bindable(null),
		title,
		onfinish
	}: {
		/** The run to follow; null closes the dialog. */
		updateId: string | null;
		title: string;
		/** Called once when the run reached a final state. */
		onfinish?: () => void;
	} = $props();
</script>

<Dialog.Root
	bind:open={
		() => updateId !== null,
		(v) => {
			if (v) return;
			updateId = null;
			// the run is now a background job: the tray picks it up at once
			void jobsTray.refresh();
		}
	}
>
	<Dialog.Content data-testid="update-dialog" class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{m.selfupdate_progress_desc()}</Dialog.Description>
		</Dialog.Header>
		{#if updateId}
			<UpdateProgress {updateId} {onfinish} />
		{/if}
		<div class="flex flex-wrap justify-end gap-2">
			<Dialog.Close>
				{#snippet child({ props })}
					<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
				{/snippet}
			</Dialog.Close>
		</div>
	</Dialog.Content>
</Dialog.Root>
