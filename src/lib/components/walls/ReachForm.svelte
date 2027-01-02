<script lang="ts">
	// Which of the other services of this server an app uses: all of them, or the ones picked here.
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import RefusedList from '#lib/components/walls/RefusedList.svelte';
	import WallsNotices from '#lib/components/walls/WallsNotices.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import type { ReachItem, ReachView } from '#lib/walls.js';

	let { view, action }: { view: ReachView; action: string } = $props();

	let limited = $state(untrack(() => view.limited));
	let given = $state<ReachItem[]>(untrack(() => view.given));
	let ports = $state(untrack(() => view.ports));
	const send = new FormSubmit({
		onok: () => toast.success(limited ? m.reach_saved_limited() : m.reach_saved_open())
	});
	const written = $derived(ports.split(/[\s,]+/).filter(Boolean));
	const refused = $derived(
		view.refused.filter((r) =>
			r.value.startsWith('port:') ? !written.includes(r.value.slice(5)) : !given.includes(r.value)
		)
	);
	const add = (value: string): void => {
		if (value.startsWith('port:')) ports = [...written, value.slice(5)].join(', ');
		else given = [...given, value as ReachItem];
	};
</script>

<form
	method="POST"
	{action}
	class="flex min-w-0 flex-col gap-4"
	use:enhance={send.enhance}
	data-testid="reach"
>
	<input type="hidden" name="id" value={view.id} />
	<FormError message={send.error ?? undefined} />
	<WallsNotices {view} />
	<SwitchField
		id="reach-limited"
		name="limited"
		label={m.reach_switch()}
		help={view.kind === 'app' ? m.reach_switch_help_app() : m.reach_switch_help_stack()}
		bind:checked={limited}
	/>
	{#if limited}
		{#if view.named.length}
			<Muted>{m.reach_named({ names: view.named.join(', ') })}</Muted>
		{/if}
		{#if view.options.length}
			<CheckboxList id="reach" name="given" options={view.options} bind:selected={given} />
		{/if}
		{#if view.kind === 'app'}
			<TextField
				id="reach-ports"
				name="ports"
				label={m.reach_ports()}
				help={m.reach_ports_help()}
				error={send.fieldErrors.ports}
				inputmode="numeric"
				maxlength={1000}
				bind:value={ports}
			/>
		{/if}
		<RefusedList items={refused} onadd={add} />
	{/if}
	<div>
		<LoadingButton type="submit" class="tap" loading={send.busy}>
			{send.busy ? m.egress_submitting() : m.egress_submit()}
		</LoadingButton>
	</div>
</form>
