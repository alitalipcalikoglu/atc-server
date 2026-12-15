<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';

	type Data = Record<string, unknown>;

	let {
		open = $bindable(false),
		title,
		description,
		action,
		fields = {},
		submitLabel,
		danger = false,
		disabled = false,
		keepOpen = false,
		cancelLabel = m.action_cancel(),
		onsuccess,
		children,
		extraActions
	}: {
		/** Buttons between cancel and submit (a secondary verb such as a search). */
		extraActions?: Snippet;
		open?: boolean;
		title: string;
		/** Impact text; for `danger` it states what disappears. */
		description: string;
		/** Form action URL, e.g. `?/mkdir`. */
		action: string;
		/** Hidden inputs submitted with the form. */
		fields?: Record<string, string>;
		submitLabel: string;
		/** Destructive confirm: an alert dialog with the solid red button. */
		danger?: boolean;
		disabled?: boolean;
		/** Stay open after a successful submit (results are shown inside the dialog). */
		keepOpen?: boolean;
		cancelLabel?: string;
		/** Called with the action data after the page data was refreshed. */
		onsuccess?: (data: Data) => void;
		/** The form fields; receives the field errors of the last failed submit. */
		children?: Snippet<[Record<string, string>]>;
	} = $props();

	let busy = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});

	// every opening starts without the previous attempt's errors
	$effect(() => {
		if (open) {
			error = null;
			fieldErrors = {};
		}
	});
</script>

{#snippet formBody()}
	<form
		method="POST"
		{action}
		class="grid min-w-0 gap-4"
		use:enhance={() => {
			busy = true;
			error = null;
			fieldErrors = {};
			return async ({ result, update }) => {
				busy = false;
				const data = result.type === 'success' ? result.data : undefined;
				if (data?.ok) {
					// close and hand over first: the page refresh may take a while (a backup check holds
					// the repository lock, so the backups load waits on restic) and must not keep the
					// dialog open as if nothing had happened
					onsuccess?.(data);
					if (!keepOpen) open = false;
					await update({ reset: false });
				} else if (data) {
					error = typeof data.error === 'string' ? data.error : m.files_error_invalid();
					fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
				} else if (result.type !== 'redirect') {
					error = m.files_error_invalid();
				}
			};
		}}
	>
		{#each Object.entries(fields) as [name, value] (name)}
			<input type="hidden" {name} {value} />
		{/each}
		<FormError message={error ?? undefined} />
		{@render children?.(fieldErrors)}
		<div class="flex flex-wrap justify-end gap-2">
			{#if danger}
				<AlertDialog.Cancel>{cancelLabel}</AlertDialog.Cancel>
				<LoadingButton
					type="submit"
					loading={busy}
					{disabled}
					class="tap bg-destructive text-on-accent hover:bg-destructive/90"
				>
					{submitLabel}
				</LoadingButton>
			{:else}
				<Dialog.Close>
					{#snippet child({ props })}
						<LoadingButton {...props} variant="secondary" class="tap">
							{cancelLabel}
						</LoadingButton>
					{/snippet}
				</Dialog.Close>
				{#if extraActions}{@render extraActions()}{/if}
				<LoadingButton type="submit" loading={busy} {disabled} class="tap">
					{submitLabel}
				</LoadingButton>
			{/if}
		</div>
	</form>
{/snippet}

{#if danger}
	<AlertDialog.Root bind:open>
		<AlertDialog.Content>
			<AlertDialog.Header>
				<AlertDialog.Title>{title}</AlertDialog.Title>
				<AlertDialog.Description>{description}</AlertDialog.Description>
			</AlertDialog.Header>
			{@render formBody()}
		</AlertDialog.Content>
	</AlertDialog.Root>
{:else}
	<Dialog.Root bind:open>
		<Dialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto">
			<Dialog.Header>
				<Dialog.Title>{title}</Dialog.Title>
				<Dialog.Description>{description}</Dialog.Description>
			</Dialog.Header>
			{@render formBody()}
		</Dialog.Content>
	</Dialog.Root>
{/if}
