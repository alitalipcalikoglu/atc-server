<script lang="ts">
	// Where an app may connect to: everywhere, or only what is written. The same form on the page
	// of an app, of a built image and in the window of a stack.
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { openReasons, type EgressView } from '#lib/egress.js';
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
	const refused = $derived(view.refused.filter((r) => !written.includes(r)).slice(0, 20));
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
	{#if view.failed !== null}
		<Notice tone="warn" title={m.egress_failed_title()}>
			{m.egress_failed({ why: view.failed })}
		</Notice>
	{/if}
	{#if view.open.length}
		<Notice tone="warn" title={m.egress_open_title()}>
			{#each view.open as o (o.container)}
				<p><strong>{o.container}</strong>: {openReasons[o.reason]()}</p>
			{/each}
		</Notice>
	{/if}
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
		{#if refused.length}
			<div class="flex min-w-0 flex-col gap-2" data-testid="egress-refused">
				<Muted>{m.egress_refused()}</Muted>
				<div class="flex flex-wrap gap-2">
					{#each refused as r (r)}
						<Button
							variant="outline"
							size="sm"
							class="tap font-mono"
							title={m.egress_refused_add({ address: r })}
							aria-label={m.egress_refused_add({ address: r })}
							onclick={() => add(r)}
						>
							<PlusIcon aria-hidden="true" />{r}
						</Button>
					{/each}
				</div>
			</div>
		{/if}
	{/if}
	<div>
		<LoadingButton type="submit" class="tap" loading={send.busy}>
			{send.busy ? m.egress_submitting() : m.egress_submit()}
		</LoadingButton>
	</div>
</form>
