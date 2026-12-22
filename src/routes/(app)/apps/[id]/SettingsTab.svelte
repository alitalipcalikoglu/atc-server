<script lang="ts">
	import type { QuotaStatus } from '#lib/server/disk-quota.js';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { act } from '#lib/action-url.js';
	import { emptyAppValues, type AppValues, type SourceValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import AppFields from '../AppFields.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import VpnAccessCard from '#lib/components/vpn/VpnAccessCard.svelte';
	import type { VpnAccessView } from '#lib/vpn.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';

	let {
		app,
		settings,
		runtimes,
		diskUsedBytes = null,
		quota = null,
		vpn = null
	}: {
		vpn?: VpnAccessView | null;
		quota?: QuotaStatus | null;
		app: { id: string; name: string; user: string; dir: string };
		settings: Omit<AppValues, keyof SourceValues>;
		runtimes: readonly string[];
		diskUsedBytes?: number | null;
	} = $props();

	let values = $state<AppValues>(untrack(() => ({ ...emptyAppValues(), ...settings })));
	const send = new FormSubmit({
		onok: () => toast.success(m.apps_settings_saved({ name: values.name }))
	});
</script>

<!-- each group of settings is its own card, two to a row; one form saves them all -->
<form
	method="POST"
	action={act('update')}
	class="flex min-w-0 flex-col gap-section"
	use:enhance={send.enhance}
>
	<FormError message={send.error ?? undefined} />
	<AppFields
		bind:values
		{runtimes}
		errors={send.fieldErrors}
		idPrefix="app-settings"
		mode="edit"
		cards
		{diskUsedBytes}
		{quota}
	/>
	<div>
		<LoadingButton type="submit" class="tap" loading={send.busy}>
			{send.busy ? m.action_saving() : m.action_save()}
		</LoadingButton>
	</div>
</form>

{#if vpn}
	<VpnAccessCard access={vpn} />
{/if}

<SectionCard title={m.apps_danger_title()} description={m.apps_danger_desc()}>
	<ConfirmForm
		action={act('delete')}
		fields={{ id: app.id }}
		label={m.apps_delete()}
		title={m.apps_delete_title({ name: app.name })}
		description={m.apps_delete_desc({ user: app.user, dir: app.dir })}
		confirmLabel={m.apps_delete_submit()}
		failed={(error: string) => toast.error(error)}
	/>
</SectionCard>
