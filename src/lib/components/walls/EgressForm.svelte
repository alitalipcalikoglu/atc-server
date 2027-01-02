<script lang="ts">
	// Where an app may connect to: everywhere, or only what is written. The same form on the page
	// of an app, of a built image and in the window of a stack.
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import RefusedList from '#lib/components/walls/RefusedList.svelte';
	import WallsNotices from '#lib/components/walls/WallsNotices.svelte';
	import type { EgressView } from '#lib/walls.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';

	let { view, action }: { view: EgressView; action: string } = $props();

	let limited = $state(untrack(() => view.limited));
	let allow = $state(untrack(() => view.allow));
	const send = new FormSubmit({
		onok: () => toast.success(limited ? m.egress_saved_limited() : m.egress_saved_open())
	});
	const written = $derived(allow.split('\n').map((l) => l.trim()));
	const refused = $derived(view.refused.filter((r) => !written.includes(r)));
	const add = (line: string): void => {
		allow = [...written.filter(Boolean), line].join('\n');
	};
</script>

<form
	method="POST"
	{action}
	class="flex min-w-0 flex-col gap-4"
	use:enhance={send.enhance}
	data-testid="egress"
>
	<input type="hidden" name="id" value={view.id} />
	<FormError message={send.error ?? undefined} />
	<WallsNotices {view} />
	<SwitchField
		id="egress-limited"
		name="limited"
		label={m.egress_switch()}
		help={m.egress_switch_help()}
		bind:checked={limited}
	/>
	{#if limited}
		<TextareaField
			id="egress-allow"
			name="allow"
			label={m.egress_allow()}
			help={m.egress_allow_help()}
			error={send.fieldErrors.allow}
			rows={6}
			mono
			plain
			bind:value={allow}
		/>
		{#if view.unknown.length}
			<Notice tone="warn" title={m.egress_unknown_title()}>
				{m.egress_unknown({ names: view.unknown.join(', ') })}
			</Notice>
		{/if}
		<RefusedList items={refused.map((value) => ({ value, label: value }))} onadd={add} />
	{/if}
	<div>
		<LoadingButton type="submit" class="tap" loading={send.busy}>
			{send.busy ? m.egress_submitting() : m.egress_submit()}
		</LoadingButton>
	</div>
</form>
