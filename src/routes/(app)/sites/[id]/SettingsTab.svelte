<script lang="ts">
	import { siteDeleteDesc } from '#lib/sites-labels.js';
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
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

	let {
		site,
		apps,
		targets
	}: {
		site: SiteView;
		apps: readonly { id: string; name: string }[];
		targets: readonly SiteTarget[];
	} = $props();

	let values = $state<SiteValues>(untrack(() => valuesOf(site)));
	const send = new FormSubmit({
		onok: () => toast.success(m.sites_edit_done({ name: values.name }))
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
			fields={{ id: site.id }}
			label={m.sites_delete()}
			title={m.sites_delete_title({ name: site.name })}
			description={siteDeleteDesc(site)}
			confirmLabel={m.sites_delete_submit()}
			failed={(error: string) => toast.error(error)}
		/>
	</SectionCard>
</CardGrid>
