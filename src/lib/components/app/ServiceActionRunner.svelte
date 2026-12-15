<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { CONFIRMED_ACTIONS, type ServiceAction } from '#lib/services.js';

	let {
		children
	}: {
		children: Snippet<[(unit: string, verb: ServiceAction) => void, boolean]>;
	} = $props();

	type Target = { unit: string; verb: ServiceAction };

	let form: HTMLFormElement | undefined = $state();
	let submitted = $state<Target>({ unit: '', verb: 'start' });
	let confirming = $state<Target | null>(null);
	let open = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);

	const done: Record<ServiceAction, (p: { name: string }) => string> = {
		start: m.services_done_start,
		stop: m.services_done_stop,
		restart: m.services_done_restart,
		reload: m.services_done_reload,
		enable: m.services_done_enable,
		disable: m.services_done_disable
	};
	const confirmTitle = (t: Target): string =>
		t.verb === 'stop'
			? m.services_confirm_stop_title({ name: t.unit })
			: t.verb === 'restart'
				? m.services_confirm_restart_title({ name: t.unit })
				: m.services_confirm_disable_title({ name: t.unit });
	const confirmText = (t: Target): string =>
		t.verb === 'stop'
			? m.services_confirm_stop_description({ name: t.unit })
			: t.verb === 'restart'
				? m.services_confirm_restart_description({ name: t.unit })
				: m.services_confirm_disable_description({ name: t.unit });
	const confirmLabel = (t: Target): string =>
		t.verb === 'stop'
			? m.services_confirm_stop()
			: t.verb === 'restart'
				? m.services_confirm_restart()
				: m.services_confirm_disable();

	async function submit(target: Target): Promise<void> {
		submitted = target;
		await tick();
		form?.requestSubmit();
	}

	function run(unit: string, verb: ServiceAction): void {
		if (busy) return;
		if (CONFIRMED_ACTIONS.includes(verb)) {
			confirming = { unit, verb };
			open = true;
		} else {
			void submit({ unit, verb });
		}
	}
</script>

<!-- hidden carrier form: an empty block element would still claim a gap slot in the page's flex column -->
<form
	bind:this={form}
	method="POST"
	action="?/action"
	class="hidden"
	use:enhance={() => {
		busy = true;
		error = null;
		const target = submitted;
		return async ({ result, update }) => {
			busy = false;
			if (result.type === 'success' && (result.data as { ok?: boolean } | undefined)?.ok) {
				toast.success(done[target.verb]({ name: target.unit }));
			} else if (result.type === 'success') {
				error =
					(result.data as { error?: string } | undefined)?.error ?? m.services_error_invalid();
			} else if (result.type === 'failure' || result.type === 'error') {
				error = m.services_error_invalid();
			}
			await update({ reset: false });
		};
	}}
>
	<input type="hidden" name="unit" value={submitted.unit} />
	<input type="hidden" name="verb" value={submitted.verb} />
</form>

<FormError message={error ?? undefined} />

{@render children(run, busy)}

<AlertDialog.Root bind:open>
	<AlertDialog.Content>
		{#if confirming}
			<AlertDialog.Header>
				<AlertDialog.Title>{confirmTitle(confirming)}</AlertDialog.Title>
				<AlertDialog.Description>{confirmText(confirming)}</AlertDialog.Description>
			</AlertDialog.Header>
			<AlertDialog.Footer>
				<AlertDialog.Cancel>{m.action_cancel()}</AlertDialog.Cancel>
				<AlertDialog.Action
					class="bg-destructive text-on-accent hover:bg-destructive/90"
					onclick={() => {
						const target = confirming;
						open = false;
						if (target) void submit(target);
					}}
				>
					{confirmLabel(confirming)}
				</AlertDialog.Action>
			</AlertDialog.Footer>
		{/if}
	</AlertDialog.Content>
</AlertDialog.Root>
