<script lang="ts">
	// Small / medium / large for a log dialog: three icon buttons, the active one pressed.
	import Maximize2Icon from '@lucide/svelte/icons/maximize-2';
	import Minimize2Icon from '@lucide/svelte/icons/minimize-2';
	import SquareIcon from '@lucide/svelte/icons/square';
	import { Button } from '#lib/components/ui/button/index.js';
	import { DIALOG_SIZES, type DialogSize } from '#lib/dialog-size.js';
	import * as m from '#lib/paraglide/messages.js';

	let { size = $bindable('sm') }: { size?: DialogSize } = $props();

	const labels: Record<DialogSize, () => string> = {
		sm: m.dialog_size_small,
		md: m.dialog_size_medium,
		lg: m.dialog_size_large
	};
	const icons = { sm: Minimize2Icon, md: SquareIcon, lg: Maximize2Icon } as const;
</script>

<div class="flex items-center gap-1" role="group" aria-label={m.dialog_size_label()}>
	{#each DIALOG_SIZES as s (s)}
		{@const Icon = icons[s]}
		<Button
			type="button"
			variant={size === s ? 'secondary' : 'ghost'}
			size="icon"
			class="tap"
			aria-label={labels[s]()}
			title={labels[s]()}
			aria-pressed={size === s}
			onclick={() => (size = s)}
		>
			<Icon />
		</Button>
	{/each}
</div>
