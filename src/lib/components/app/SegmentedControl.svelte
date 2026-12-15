<script lang="ts" generics="T extends string">
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';

	let {
		value,
		options,
		label,
		onchange
	}: {
		value: T;
		options: readonly { value: T; label: string }[];
		label: string;
		onchange: (value: T) => void;
	} = $props();
</script>

<ToggleGroup.Root
	type="single"
	variant="outline"
	class="flex-wrap"
	{value}
	aria-label={label}
	onValueChange={(v) => {
		// a single group deselects on a second click; a segmented control always keeps one value
		const next = options.find((o) => o.value === v);
		if (next && next.value !== value) onchange(next.value);
	}}
>
	{#each options as option (option.value)}
		<ToggleGroup.Item value={option.value} class="tap min-w-12">{option.label}</ToggleGroup.Item>
	{/each}
</ToggleGroup.Root>
