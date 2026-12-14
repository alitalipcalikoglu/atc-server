<script lang="ts">
	import CircleHelpIcon from '@lucide/svelte/icons/circle-help';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { text }: { text: string } = $props();
</script>

<Tooltip.Root>
	<Tooltip.Trigger
		class="tap inline-flex min-w-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
		aria-label={m.hint_label()}
	>
		<CircleHelpIcon class="size-4" />
	</Tooltip.Trigger>
	<Tooltip.Content>{text}</Tooltip.Content>
</Tooltip.Root>
