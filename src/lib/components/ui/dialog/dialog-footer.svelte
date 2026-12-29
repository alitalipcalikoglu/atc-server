<script lang="ts">
	import { Dialog as DialogPrimitive } from "bits-ui";
	import * as m from '#lib/paraglide/messages.js';
	import { Button } from "#lib/components/ui/button/index.js";
	import { cn, type WithElementRef } from "#lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		ref = $bindable(null),
		class: className,
		children,
		showCloseButton = false,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
		showCloseButton?: boolean;
	} = $props();
</script>

<!-- stays at the bottom edge while a long body scrolls: the button that saves is always in sight -->
<div
	bind:this={ref}
	data-slot="dialog-footer"
	class={cn("sticky -bottom-6 z-10 -mx-6 -mb-6 border-t bg-popover px-6 py-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
	{...restProps}
>
	{@render children?.()}
	{#if showCloseButton}
		<DialogPrimitive.Close>
			{#snippet child({ props })}
				<Button variant="outline" {...props}>{m.dialog_close()}</Button>
			{/snippet}
		</DialogPrimitive.Close>
	{/if}
</div>
