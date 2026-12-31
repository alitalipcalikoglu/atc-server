<script lang="ts">
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { jobIdOf } from '#lib/job-id.js';
	import type { DialogSize } from '#lib/dialog-size.js';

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
		refresh = 'ok',
		cancelLabel = m.action_cancel(),
		onsuccess,
		onjob,
		children,
		extraActions,
		size = 'sm'
	}: {
		/** The size the dialog opens at; the S/M/L switch still changes it. */
		size?: DialogSize;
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
		/** `always`: a refusal too fetches the page again, because what it showed was out of date. */
		refresh?: 'ok' | 'always';
		cancelLabel?: string;
		/** Called with the action data after the page data was refreshed. */
		onsuccess?: (data: Data) => void;
		/** Called with the job the action started; not at all when it started none. */
		onjob?: (jobId: string, data: Data) => void;
		/** The form fields; receives the field errors of the last failed submit. */
		children?: Snippet<[Record<string, string>]>;
	} = $props();

	// the dialog stays open, its button turning, until the page shows the result: a deleted row is
	// gone and a new one is there when it closes. An answer that started a job hands over at once:
	// the job's own window is the feedback, the page refresh goes on under it
	const startedJob = (data: Data) => jobIdOf(data) !== null;
	const finish = (data: Data) => {
		const job = jobIdOf(data);
		if (job) onjob?.(job, data);
		onsuccess?.(data);
		if (!keepOpen) open = false;
	};
	const send = new FormSubmit({
		// svelte-ignore state_referenced_locally
		refresh,
		onok: (data) => {
			if (startedJob(data)) finish(data);
		},
		onsettled: (data) => {
			if (!startedJob(data)) finish(data);
		}
	});

	// every opening starts without the previous attempt's errors
	whenOpened(
		() => open,
		() => send.clear()
	);
</script>

{#snippet formBody()}
	<form method="POST" {action} class="grid min-w-0 gap-4" use:enhance={send.enhance}>
		{#each Object.entries(fields) as [name, value] (name)}
			<input type="hidden" {name} {value} />
		{/each}
		<FormError message={send.error ?? undefined} />
		{@render children?.(send.fieldErrors)}
		<Dialog.Footer class="flex-row flex-wrap justify-end">
			{#if danger}
				<AlertDialog.Cancel>{cancelLabel}</AlertDialog.Cancel>
				{#if extraActions}{@render extraActions()}{/if}
				<LoadingButton
					type="submit"
					loading={send.busy}
					{disabled}
					class="tap bg-danger-solid text-on-accent hover:bg-danger-solid/90"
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
				<!-- the other branch's submit: one of the two is drawn; dup-check: allow multi-primary -->
				<LoadingButton type="submit" loading={send.busy} {disabled} class="tap">
					{submitLabel}
				</LoadingButton>
			{/if}
		</Dialog.Footer>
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
		<Dialog.Content {size}>
			<Dialog.Header>
				<Dialog.Title>{title}</Dialog.Title>
				<Dialog.Description>{description}</Dialog.Description>
			</Dialog.Header>
			{@render formBody()}
		</Dialog.Content>
	</Dialog.Root>
{/if}
