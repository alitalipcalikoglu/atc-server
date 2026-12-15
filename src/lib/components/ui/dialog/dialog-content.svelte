<script lang="ts">
	import { Dialog as DialogPrimitive } from "bits-ui";
	import { outsideDoubleClick } from '#lib/dialog-dismiss.js';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from "#lib/components/ui/button/index.js";
	import { cn, type WithoutChildrenOrChild } from "#lib/utils.js";
	import DialogOverlay from "./dialog-overlay.svelte";
	import DialogPortal from "./dialog-portal.svelte";
	import type { Snippet } from "svelte";
	import type { ComponentProps } from "svelte";
	import { DIALOG_SIZES, DIALOG_SIZE_CLASSES, type DialogSize } from "#lib/dialog-size.js";
	import * as m from "#lib/paraglide/messages.js";

	let {
		ref = $bindable(null),
		class: className,
		portalProps,
		children,
		showCloseButton = true,
		resizable = true,
		size = $bindable("sm"),
		...restProps
	}: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
		children: Snippet;
		showCloseButton?: boolean;
		/** Set false to drop the S/M/L size switch beside the close button. */
		resizable?: boolean;
		/** The current preset size; panes inside follow it through `group-data-[size=…]` variants. */
		size?: DialogSize;
	} = $props();
	const sizeLabels: Record<DialogSize, () => string> = {
		sm: m.dialog_size_small,
		md: m.dialog_size_medium,
		lg: m.dialog_size_large
	};
	// a single click outside keeps the dialog open; a double click or Escape closes it
	const onInteractOutside = outsideDoubleClick();
</script>

<DialogPortal {...portalProps}>
	<DialogOverlay />
	<DialogPrimitive.Content
		bind:ref
		data-slot="dialog-content"
		data-size={size}
		{onInteractOutside}
		class={cn(
			"group max-h-[calc(100dvh-2rem)] overflow-y-auto bg-popover text-popover-foreground data-open:animate-in data-closed:animate-out data-closed:fade-out-0 data-open:fade-in-0 data-closed:zoom-out-95 data-open:zoom-in-95 ring-foreground/10 grid max-w-[calc(100%_-_2rem)] gap-6 rounded-xl p-6 text-sm ring-1 duration-100 sm:max-w-md fixed top-1/2 left-1/2 z-50 w-full -translate-x-1/2 -translate-y-1/2 outline-none",
			// room for the size switch and the close button; on phones only the close button shows
			"[&_[data-slot=dialog-header]]:pr-8 sm:[&_[data-slot=dialog-header]]:pr-40",
			className,
			// after the caller's class so a chosen size overrides a dialog's own width
			size !== "sm" && DIALOG_SIZE_CLASSES[size]
		)}
		{...restProps}
	>
		{@render children?.()}
		<div class="absolute top-4 right-4 flex items-center gap-1">
			{#if resizable}
				<!-- S / M / L: lettered boxes, the active one filled -->
				<div
					class="flex items-center gap-0.5 rounded-md border border-border p-0.5 max-sm:hidden"
					role="group"
					aria-label={m.dialog_size_label()}
				>
					{#each DIALOG_SIZES as s (s)}
						<Button
							type="button"
							variant={size === s ? "secondary" : "ghost"}
							size="icon-sm"
							class="size-7 rounded-sm text-xs font-semibold"
							aria-label={sizeLabels[s]()}
							title={sizeLabels[s]()}
							aria-pressed={size === s}
							onclick={() => (size = s)}
						>
							{s === "sm" ? "S" : s === "md" ? "M" : "L"}
						</Button>
					{/each}
				</div>
			{/if}
			{#if showCloseButton}
				<DialogPrimitive.Close data-slot="dialog-close">
					{#snippet child({ props })}
						<Button variant="ghost" size="icon-sm" {...props}>
							<XIcon />
							<span class="sr-only">{m.dialog_close()}</span>
						</Button>
					{/snippet}
				</DialogPrimitive.Close>
			{/if}
		</div>
	</DialogPrimitive.Content>
</DialogPortal>
