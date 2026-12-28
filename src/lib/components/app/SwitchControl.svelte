<script lang="ts" module>
	/** A switch that saves itself: the form action it posts and what it says afterwards. */
	export interface LiveSwitch {
		action: string;
		fields: (on: boolean) => Record<string, string>;
		done: (on: boolean) => string;
	}
</script>

<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	// The one switch of the panel. Plain, it only holds a value (`bind:checked`, sent as a hidden input
	// when it has a `name`). With `live` it saves at once; with `onchange` the page decides (a confirm).
	// In both cases it shows the saved value until the page data says otherwise.
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let {
		id,
		label,
		title,
		checked = $bindable(false),
		disabled = false,
		name,
		values = ['true', 'false'],
		onchange,
		live
	}: {
		id?: string;
		/** Accessible name. */
		label: string;
		title?: string;
		checked?: boolean;
		disabled?: boolean;
		/** Field name in the surrounding form. */
		name?: string;
		/** What the form gets for on and off. */
		values?: readonly [on: string, off: string];
		onchange?: (on: boolean) => void;
		live?: LiveSwitch;
	} = $props();

	const verbs = new RowActions();

	function set(on: boolean): void {
		if (live) void verbs.run(live.action, live.fields(on), () => live.done(on));
		else if (onchange) onchange(on);
		else checked = on;
	}
</script>

{#if name}<input type="hidden" {name} value={checked ? values[0] : values[1]} />{/if}
<Switch
	{id}
	bind:checked={() => checked, set}
	disabled={disabled || verbs.busy() || ((live || onchange) && !showsActions())}
	aria-label={label}
	{title}
/>
