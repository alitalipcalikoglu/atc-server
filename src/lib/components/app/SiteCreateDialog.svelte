<script lang="ts">
	// "New site" wherever it is opened from. Given a container, only what a container site needs is asked.
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SiteFields from '#lib/components/app/SiteFields.svelte';
	import { act } from '#lib/action-url.js';
	import type { SiteTarget } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import { showSiteWarning } from '#lib/site-warning.js';
	import { emptySiteValues, type SiteValues } from '#lib/sites.js';

	let {
		open = $bindable(),
		action = 'create',
		apps = [],
		targets,
		containerOnly = false
	}: {
		open: boolean;
		/** Name of the form action on the page that shows the dialog. */
		action?: string;
		apps?: readonly { id: string; name: string }[];
		targets: readonly SiteTarget[];
		/** Opened from a container or a stack: `targets` holds just those. */
		containerOnly?: boolean;
	} = $props();

	let values = $state<SiteValues>(emptySiteValues());

	// every opening starts empty, or from the container it was opened on
	$effect(() => {
		if (!open) return;
		untrack(() => {
			const t = containerOnly ? targets[0] : undefined;
			values = emptySiteValues();
			if (!t) return;
			values.kind = 'container';
			values.container = t.ref;
			values.containerPort = String(t.ports[0] ?? '');
		});
	});
</script>

<FormDialog
	bind:open
	title={m.sites_create_title()}
	description={containerOnly ? m.sites_create_container_desc() : m.sites_create_desc()}
	action={act(action)}
	submitLabel={m.sites_create_submit()}
	onsuccess={(d: Record<string, unknown>) => {
		toast.success(m.sites_create_done({ name: values.name }));
		showSiteWarning(d.warning);
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<SiteFields bind:values {apps} {targets} {containerOnly} {errors} idPrefix="sites-create" />
	{/snippet}
</FormDialog>
