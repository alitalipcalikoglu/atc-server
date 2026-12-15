<script lang="ts">
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		label,
		title,
		description,
		confirmLabel,
		onconfirm,
		open = $bindable(false),
		trigger = true
	}: {
		/** Trigger label; a button that opens a dialog ends with an ellipsis. */
		label: string;
		title: string;
		/** Impact text: what disappears, what restarts, what is kept. */
		description: string;
		confirmLabel: string;
		onconfirm: () => void | Promise<void>;
		/** Bound by callers that open the dialog from a menu item instead of the trigger. */
		open?: boolean;
		/** Set false to render only the dialog; the caller opens it through `open`. */
		trigger?: boolean;
	} = $props();
</script>

<AlertDialog.Root bind:open>
	{#if trigger}
		<AlertDialog.Trigger>
			{#snippet child({ props })}
				<!-- danger-outline: destructive tone, outlined; the solid red lives only in the dialog -->
				<Button
					{...props}
					variant="outline"
					class="border-destructive/50 text-destructive hover:text-destructive"
				>
					{label}
				</Button>
			{/snippet}
		</AlertDialog.Trigger>
	{/if}
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{title}</AlertDialog.Title>
			<AlertDialog.Description>{description}</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>{m.action_cancel()}</AlertDialog.Cancel>
			<AlertDialog.Action
				class="bg-destructive text-on-accent hover:bg-destructive/90"
				onclick={() => onconfirm()}
			>
				{confirmLabel}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
