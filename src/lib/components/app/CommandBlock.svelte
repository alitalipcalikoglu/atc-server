<script lang="ts">
	// One command to type somewhere else (the user's own computer), with a copy button.
	import CopyButton from '#lib/components/app/CopyButton.svelte';

	let { command, label }: { command: string; label: string } = $props();
</script>

<div class="flex min-w-0 items-center gap-2">
	<code class="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 text-sm wrap-anywhere">
		{command}
	</code>
	<CopyButton value={command} {label} />
</div>
