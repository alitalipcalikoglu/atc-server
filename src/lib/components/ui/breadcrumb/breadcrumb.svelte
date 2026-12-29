<script lang="ts">
	import type { WithElementRef } from "#lib/utils.js";
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from "#lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLElement>> = $props();
</script>

<nav
	bind:this={ref}
	data-slot="breadcrumb"
	aria-label={m.crumbs_label()}
	class={cn(className)}
	{...restProps}
>
	{@render children?.()}
</nav>
