<script lang="ts">
	import { siteDeleteDesc } from '#lib/sites-labels.js';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { valuesOf, type SiteValues, type SiteView } from '#lib/sites.js';
	import SiteFields from '#lib/components/app/SiteFields.svelte';
	import type { SiteTarget } from '#lib/docker.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { act } from '#lib/action-url.js';
	import SiteDeleteDns from '#lib/components/dns/SiteDeleteDns.svelte';
	import { showDnsDropResult } from '#lib/site-warning.js';

	let {
		site,
		apps,
		targets,
		dnsReady = false,
		onjob
	}: {
		site: SiteView;
		apps: readonly { id: string; name: string }[];
		targets: readonly SiteTarget[];
		dnsReady?: boolean;
		/** HTTPS was switched on: the job that waits for the certificate. */
		onjob: (jobId: string) => void;
	} = $props();
	let dropDns = $state(false);

	let values = $state<SiteValues>(untrack(() => valuesOf(site)));
	const send = new FormSubmit({
		revision: () => site.revision,
		onok: (d) => {
			toast.success(m.sites_edit_done({ name: values.name }));
			if (typeof d.jobId === 'string') onjob(d.jobId);
		}
	});
</script>

<CardGrid>
	<SectionCard title={m.sites_settings_title()} description={m.sites_edit_desc()}>
		<form
			method="POST"
			action={act('update')}
			class="flex min-w-0 flex-col gap-4"
			use:enhance={send.enhance}
		>
			<input type="hidden" name="id" value={site.id} />
			<FormError message={send.error ?? undefined} />
			<SiteFields
				bind:values
				{apps}
				{targets}
				errors={send.fieldErrors}
				idPrefix="site-settings"
				savedKind={site.kind}
			/>
			<div>
				<LoadingButton type="submit" class="tap" loading={send.busy}>
					{send.busy ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</SectionCard>

	<SectionCard title={m.sites_danger_title()} description={m.sites_danger_desc()}>
		<ConfirmForm
			action={act('delete')}
			fields={{ id: site.id, dns: dropDns ? '1' : '0' }}
			label={m.sites_delete()}
			title={m.sites_delete_title({ name: site.name })}
			description={siteDeleteDesc(site)}
			confirmLabel={m.sites_delete_submit()}
			done={(d: Record<string, unknown> | undefined) => showDnsDropResult(d?.dnsDrop)}
			failed={(error: string) => toast.error(error)}
		>
			{#if dnsReady}<SiteDeleteDns id="site-delete-dns" bind:checked={dropDns} />{/if}
		</ConfirmForm>
	</SectionCard>
</CardGrid>
