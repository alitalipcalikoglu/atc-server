<script lang="ts">
	// A setting that is on or off: label and description on the left, the switch on the right.
	import type { ComponentProps, Snippet } from 'svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';

	let {
		description,
		badge,
		checked = $bindable(false),
		...rest
	}: ComponentProps<typeof SwitchControl> & {
		description?: string;
		/** Status badges, shown right after the label. */
		badge?: Snippet;
	} = $props();
</script>

<SettingRow label={rest.label} {description} {badge}>
	{#snippet control()}<SwitchControl {...rest} bind:checked />{/snippet}
</SettingRow>
