<script lang="ts">
	import type { QuotaStatus } from '#lib/server/host/disk-quota.js';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import PersistPaths from './PersistPaths.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import { act } from '#lib/action-url.js';
	import { emptyAppValues, type AppValues, type SourceValues } from '#lib/apps.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';
	import AppFields from '../AppFields.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import VpnAccessCard from '#lib/components/vpn/VpnAccessCard.svelte';
	import EgressCard from '#lib/components/walls/EgressCard.svelte';
	import type { EgressView } from '#lib/egress.js';
	import type { VpnAccessView } from '#lib/vpn.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';

	let {
		app,
		settings,
		revision,
		runtimes,
		php,
		diskUsedBytes = null,
		quota = null,
		vpn = null,
		egress = null
	}: {
		egress?: EgressView | null;
		vpn?: VpnAccessView | null;
		quota?: QuotaStatus | null;
		app: { id: string; name: string; user: string; dir: string };
		settings: Omit<AppValues, keyof SourceValues>;
		revision: string;
		runtimes: readonly string[];
		php: readonly PhpVersionView[];
		diskUsedBytes?: number | null;
	} = $props();

	let values = $state<AppValues>(untrack(() => ({ ...emptyAppValues(), ...settings })));
	/** Kept paths the form did not take by name: the running release holds files there. */
	let unmoved = $state<string[]>([]);
	const send = new FormSubmit({
		revision: () => revision,
		onstart: () => (unmoved = []),
		onok: () => toast.success(m.apps_settings_saved({ name: values.name })),
		onerror: (_error, data) => {
			const paths: unknown = data?.unmoved;
			unmoved = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : [];
		}
	});
	// moving a path is a change of these settings by the form itself: it goes on from there
	let moving = false;
	$effect(() => {
		void revision;
		if (!moving) return;
		moving = false;
		send.follow();
	});
	function moved(path: string): void {
		moving = true;
		unmoved = unmoved.filter((p) => p !== path);
		// the list has the path now: what the form said about it no longer holds
		if (unmoved.length === 0) send.clear();
	}
</script>

{#if unmoved.length}
	<Notice tone="warn" title={m.apps_unmoved_title()} testid="unmoved-paths">
		<p>{m.apps_unmoved_desc()}</p>
		<PersistPaths name={app.name} items={unmoved.map((path) => ({ path }))} ondone={moved} />
	</Notice>
{/if}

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
		{php}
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
{#if egress}
	<EgressCard view={egress} action={act('egress')} />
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
