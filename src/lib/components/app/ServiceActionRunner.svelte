<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { CONFIRMED_ACTIONS, type ServiceAction } from '#lib/services.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { live } from '#lib/live.svelte.js';

	let {
		action = '?/action',
		children
	}: {
		/** The `action` form action that runs the verb; another page's when shown in a dialog. */
		action?: string;
		children: Snippet<[(unit: string, verb: ServiceAction) => void, boolean]>;
	} = $props();

	type Target = { unit: string; verb: ServiceAction };

	let form: HTMLFormElement | undefined = $state();
	let submitted = $state<Target>({ unit: '', verb: 'start' });
	let confirming = $state<Target | null>(null);
	let open = $state(false);
	const send = new FormSubmit({
		refresh: 'always',
		onok: (data) => {
			// the answer carries the unit's new state: every place that shows it changes at once
			if (typeof data.active === 'string' && typeof data.enabled === 'string')
				live.setUnit(submitted.unit, { active: data.active, enabled: data.enabled });
			// systemd is still at it (a service that takes minutes to stop): said, not called done
			if (data.pending === true) toast.info(m.services_action_pending({ name: submitted.unit }));
			else toast.success(done[submitted.verb]({ name: submitted.unit }));
		}
	});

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
		if (send.busy) return;
		if (CONFIRMED_ACTIONS.includes(verb)) {
			confirming = { unit, verb };
			open = true;
		} else {
			void submit({ unit, verb });
		}
	}
</script>

<!-- hidden carrier form: an empty block element would still claim a gap slot in the page's flex column -->
<form bind:this={form} method="POST" {action} class="hidden" use:enhance={send.enhance}>
	<input type="hidden" name="unit" value={submitted.unit} />
	<input type="hidden" name="verb" value={submitted.verb} />
</form>

<FormError message={send.error ?? undefined} />

{@render children(run, send.busy)}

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
					class="bg-danger-solid text-on-accent hover:bg-danger-solid/90"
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
