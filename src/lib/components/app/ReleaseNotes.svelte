<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';

	// A release's notes as written (Markdown shown as plain text): the update card and the
	// installed releases show them through this one box.
	let {
		notes,
		testid,
		tall = false
	}: {
		notes: string;
		testid?: string;
		/** Room for the whole text in a dialog instead of a short preview in a card. */
		tall?: boolean;
	} = $props();
</script>

<!-- A scrollable region must be reachable by keyboard. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<pre
	class={[
		'overflow-auto rounded-md border bg-background p-3 font-sans text-sm whitespace-pre-wrap text-foreground',
		tall ? 'max-h-[60vh]' : 'max-h-56'
	]}
	tabindex="0"
	aria-label={m.selfupdate_notes()}
	data-testid={testid}>{notes || m.selfupdate_no_notes()}</pre>
