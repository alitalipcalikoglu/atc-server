<script lang="ts" generics="T extends string">
	// A URL-backed list filter (all / files / db …) shown as one segmented control: picking a
	// segment navigates to its href, so the filter stays shareable and the back button works.
	import { goto } from '$app/navigation';
	import SegmentedControl from './SegmentedControl.svelte';

	let {
		value,
		options,
		label,
		href
	}: {
		value: T;
		options: readonly { value: T; label: string }[];
		/** Accessible name of the filter group. */
		label: string;
		/** The (resolved) page URL of a segment. */
		href: (value: T) => string;
	} = $props();
</script>

<nav aria-label={label}>
	<SegmentedControl
		{value}
		{options}
		{label}
		onchange={(v: T) => {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- href is resolved by the caller
			void goto(href(v));
		}}
	/>
</nav>
