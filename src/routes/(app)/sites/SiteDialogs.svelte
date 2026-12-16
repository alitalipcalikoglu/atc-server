<script lang="ts">
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { emptySiteValues, valuesOf, type ActiveSite, type SiteValues } from '#lib/sites.js';
	import SiteFields from './SiteFields.svelte';

	let {
		active = $bindable(null),
		apps
	}: { active: ActiveSite; apps: readonly { id: string; name: string }[] } = $props();

	let values = $state<SiteValues>(emptySiteValues());

	// every opening starts from the site's current values
	$effect(() => {
		const a = active;
		if (!a) return;
		untrack(() => {
			values = a.kind === 'create' ? emptySiteValues() : valuesOf(a.site);
		});
	});

	const shown = (kind: 'create' | 'edit' | 'toggle' | 'delete') => ({
		get open() {
			return active?.kind === kind;
		},
		set open(v: boolean) {
			if (!v && active?.kind === kind) active = null;
		}
	});
	const dialogs = {
		create: shown('create'),
		edit: shown('edit'),
		toggle: shown('toggle'),
		delete: shown('delete')
	};

	const act = (name: string): string => `${page.url.search ? `${page.url.search}&` : '?'}/${name}`;
	const site = $derived(active && active.kind !== 'create' ? active.site : null);
	const domains = $derived(site?.domains.join(', ') ?? '');
	const enabling = $derived(site ? !site.enabled : false);
</script>

{#if active?.kind === 'create'}
	<FormDialog
		bind:open={dialogs.create.open}
		title={m.sites_create_title()}
		description={m.sites_create_desc()}
		action={act('create')}
		submitLabel={m.sites_create_submit()}
		onsuccess={() => toast.success(m.sites_create_done({ name: values.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<SiteFields bind:values {apps} {errors} idPrefix="sites-create" />
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'edit' && site}
	<FormDialog
		bind:open={dialogs.edit.open}
		title={m.sites_edit_title({ name: site.name })}
		description={m.sites_edit_desc()}
		action={act('update')}
		fields={{ id: site.id }}
		submitLabel={m.action_save()}
		onsuccess={() => toast.success(m.sites_edit_done({ name: values.name }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<SiteFields bind:values {apps} {errors} idPrefix="sites-edit" savedKind={site.kind} />
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'toggle' && site}
	<FormDialog
		bind:open={dialogs.toggle.open}
		danger
		title={enabling
			? m.sites_enable_title({ name: site.name })
			: m.sites_disable_title({ name: site.name })}
		description={enabling ? m.sites_enable_desc({ domains }) : m.sites_disable_desc({ domains })}
		action={act('toggle')}
		fields={{ id: site.id, enabled: enabling ? '1' : '0' }}
		submitLabel={enabling ? m.sites_enable_submit() : m.sites_disable_submit()}
		onsuccess={() =>
			toast.success(
				enabling
					? m.sites_enable_done({ name: site.name })
					: m.sites_disable_done({ name: site.name })
			)}
	/>
{:else if active?.kind === 'delete' && site}
	<FormDialog
		bind:open={dialogs.delete.open}
		danger
		title={m.sites_delete_title({ name: site.name })}
		description={site.kind === 'static'
			? m.sites_delete_desc_static({ domains, dir: `/srv/sites/${site.id}` })
			: m.sites_delete_desc({ domains, dir: `/srv/sites/${site.id}` })}
		action={act('delete')}
		fields={{ id: site.id }}
		submitLabel={m.sites_delete_submit()}
		onsuccess={() => toast.success(m.sites_delete_done({ name: site.name }))}
	/>
{/if}
