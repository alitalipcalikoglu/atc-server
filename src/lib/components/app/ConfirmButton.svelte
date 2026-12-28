<script lang="ts">
	import { showsActions } from '#lib/may-change.js';
	import type { Component, Snippet } from 'svelte';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		label,
		title,
		description,
		confirmLabel,
		onconfirm,
		open = $bindable(false),
		trigger = true,
		icon,
		iconComponent: IconComponent,
		ghost = false,
		neutral = false,
		tone = 'danger',
		children
	}: {
		/** Trigger label; a button that opens a dialog ends with an ellipsis. */
		label: string;
		title: string;
		/** Impact text: what disappears, what restarts, what is kept. */
		description: string;
		confirmLabel: string;
		/** A promise keeps the dialog open until it settles. */
		onconfirm: () => unknown;
		/** Bound by callers that open the dialog from a menu item instead of the trigger. */
		open?: boolean;
		/** Set false to render only the dialog; the caller opens it through `open`. */
		trigger?: boolean;
		/** Icon-only trigger: the label becomes its accessible name and tooltip. */
		icon?: Snippet;
		/** Icon-only trigger given as a component (header actions); same rendering as `icon`. */
		iconComponent?: Component;
		/** Icon trigger without the outline (toolbar/sidebar rows of ghost icon buttons). */
		ghost?: boolean;
		/** Ghost icon in the text colour instead of red: an everyday action such as signing out. */
		neutral?: boolean;
		/**
		 * `default`: an action that changes something outside but deletes nothing (pointing a domain
		 * here): a secondary trigger and a primary confirm instead of the red ones.
		 */
		tone?: 'danger' | 'default';
		/** A choice that goes with the confirm (e.g. also delete the DNS records). */
		children?: Snippet;
	} = $props();

	let busy = $state(false);
	async function proceed(): Promise<void> {
		const work = onconfirm();
		if (!(work instanceof Promise)) {
			open = false;
			return;
		}
		busy = true;
		try {
			await work;
		} finally {
			busy = false;
			open = false;
		}
	}
</script>

<AlertDialog.Root bind:open>
	<!-- a neutral one is the own everyday action (signing out) -->
	{#if trigger && (neutral || showsActions())}
		<AlertDialog.Trigger>
			{#snippet child({ props })}
				<!-- danger-outline: destructive tone, outlined; the solid red lives only in the dialog -->
				{#if icon || IconComponent}
					<Button
						{...props}
						variant={ghost ? 'ghost' : 'outline'}
						size="icon"
						class={ghost
							? neutral
								? 'tap'
								: 'tap text-destructive hover:text-destructive'
							: 'danger-outline tap border-destructive/50 text-destructive hover:text-destructive'}
						aria-label={label}
						title={label}
					>
						{#if icon}{@render icon()}{:else if IconComponent}<IconComponent />{/if}
					</Button>
				{:else}
					<Button
						{...props}
						variant={tone === 'default' ? 'secondary' : 'outline'}
						class={tone === 'default'
							? undefined
							: 'danger-outline border-destructive/50 text-destructive hover:text-destructive'}
					>
						{label}
					</Button>
				{/if}
			{/snippet}
		</AlertDialog.Trigger>
	{/if}
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{title}</AlertDialog.Title>
			<AlertDialog.Description>{description}</AlertDialog.Description>
		</AlertDialog.Header>
		{@render children?.()}
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.action_cancel()}</AlertDialog.Cancel>
			<!-- bits-ui's Action does not close the dialog itself: work that answers with a promise keeps
			     it open, the button turning, until the page shows the result; anything else closes it -->
			<AlertDialog.Action>
				{#snippet child({ props })}
					<LoadingButton
						{...props}
						loading={busy}
						class={tone === 'default'
							? 'tap'
							: 'tap bg-danger-solid text-on-accent hover:bg-danger-solid/90'}
						onclick={proceed}
					>
						{confirmLabel}
					</LoadingButton>
				{/snippet}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
