<script lang="ts">
	// One setting with its own save button beside the field: posts the action and says what changed.
	import type { Snippet } from 'svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let {
		action,
		fields,
		done,
		submitLabel,
		changed,
		onsaved,
		children
	}: {
		action: string;
		fields: Record<string, string>;
		/** What it says once saved. */
		done: () => string;
		submitLabel: string;
		/** Nothing to save otherwise. */
		changed: boolean;
		/** Called with the fields once they are saved (an `Edited` field settles on them). */
		onsaved?: (fields: Record<string, string>) => void;
		/** The field, with its label and help. */
		children: Snippet;
	} = $props();

	const verbs = new RowActions();
	function save(event: SubmitEvent): void {
		event.preventDefault();
		const text = done();
		const sent = { ...fields };
		void verbs.run(action, sent, () => {
			onsaved?.(sent);
			return text;
		});
	}
</script>

<form onsubmit={save} class="flex flex-col gap-3 sm:flex-row sm:items-start">
	<div class="min-w-0 flex-1">{@render children()}</div>
	<!-- label (14 px) + gap (6 px): the button sits level with the field, above its help line -->
	<div class="sm:pt-5">
		<LoadingButton type="submit" class="tap" loading={verbs.busy()} disabled={!changed}>
			{submitLabel}
		</LoadingButton>
	</div>
</form>
