<script lang="ts" generics="T extends string">
	// Any number out of a short list: a labelled checkbox per option. The form gets the choice from a
	// hidden field of the caller, or from `name` as a comma-separated value.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';

	let {
		id,
		name,
		options,
		selected = $bindable(),
		all = false
	}: {
		/** Prefix of the checkbox ids. */
		id: string;
		name?: string;
		options: readonly { value: T; label: string }[];
		selected: T[];
		/** Everything is included: shown ticked and locked. */
		all?: boolean;
	} = $props();

	const toggle = (value: T, on: boolean): void => {
		selected = on ? [...new Set([...selected, value])] : selected.filter((x) => x !== value);
	};
</script>

{#if name}<input type="hidden" {name} value={selected.join(',')} />{/if}
<div class={['grid gap-x-4', options.length > 1 && 'sm:grid-cols-2']}>
	{#each options as o (o.value)}
		<div class="flex min-h-9 min-w-0 items-center gap-2">
			<Checkbox
				id="{id}-{o.value}"
				disabled={all}
				bind:checked={() => all || selected.includes(o.value), (v) => toggle(o.value, v)}
			/>
			<Label for="{id}-{o.value}" class="min-w-0 break-words">{o.label}</Label>
		</div>
	{/each}
</div>
