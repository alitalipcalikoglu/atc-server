<script lang="ts">
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import type { ActionOutcome } from '#lib/services.js';
	import * as m from '#lib/paraglide/messages.js';
	import { valuesOf, type SiteValues, type SiteView } from '#lib/sites.js';
	import SiteFields from '../SiteFields.svelte';

	let { site, apps }: { site: SiteView; apps: readonly { id: string; name: string }[] } = $props();

	let values = $state<SiteValues>(untrack(() => valuesOf(site)));
	let saving = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});

	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_settings_title()}</h2></Card.Title>
		<Card.Description>{m.sites_edit_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action={act('update')}
			class="flex min-w-0 flex-col gap-4"
			use:enhance={() => {
				saving = true;
				error = null;
				fieldErrors = {};
				return async ({ result, update }) => {
					saving = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok) {
						await update({ reset: false });
						toast.success(m.sites_edit_done({ name: values.name }));
					} else if (data) {
						error = typeof data.error === 'string' ? data.error : m.sites_error_invalid();
						fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<input type="hidden" name="id" value={site.id} />
			<FormError message={error ?? undefined} />
			<SiteFields
				bind:values
				{apps}
				errors={fieldErrors}
				idPrefix="site-settings"
				savedKind={site.kind}
			/>
			<div>
				<LoadingButton type="submit" class="tap" loading={saving}>
					{saving ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.sites_danger_title()}</h2></Card.Title>
		<Card.Description>{m.sites_danger_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<ConfirmForm
			action={act('delete')}
			fields={{ id: site.id }}
			label={m.sites_delete()}
			title={m.sites_delete_title({ name: site.name })}
			description={m.sites_delete_desc_static({
				domains: site.domains.join(', '),
				dir: `/srv/sites/${site.id}`
			})}
			confirmLabel={m.sites_delete_submit()}
			onresult={(r: ActionOutcome) => {
				if (r.type === 'success' && r.data?.ok === false)
					toast.error(typeof r.data.error === 'string' ? r.data.error : m.sites_error_invalid());
			}}
		/>
	</Card.Content>
</Card.Root>
