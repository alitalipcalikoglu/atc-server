<script lang="ts">
	// One service without leaving the page: its state, the start/stop/restart verbs and the details,
	// as on its own page (the panel home opens Caddy this way). The verbs post to that page.
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ServiceDetails from '#lib/components/service/ServiceDetails.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { routeAction } from '#lib/action-url.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import { stateLabel } from '#lib/service-labels.js';
	import { activeTone } from '#lib/services.js';
	import { live } from '#lib/live.svelte.js';
	import type { ServiceDetail } from '#lib/server/host/system.js';

	let {
		open = $bindable(false),
		name,
		service: given,
		failed = false
	}: {
		open?: boolean;
		name: string;
		/** null while it is asked for (a window whose data comes when it opens). */
		service: ServiceDetail | null;
		failed?: boolean;
	} = $props();
	const service = $derived(given && live.unit(name, given));

	const page = $derived(`/server/services/${encodeURIComponent(name)}`);
</script>

<ViewDialog bind:open title={name} testid="service-dialog">
	{#if service}
		<ServiceActionRunner action={routeAction(page, 'action')}>
			{#snippet children(run, busy)}
				<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
					<StatusBadge tone={activeTone(service.active)} text={stateLabel(service.active)} />
					<ServiceActionMenu
						{name}
						active={service.active}
						enabled={service.enabled}
						primary={service.active === 'active' ? 'restart' : 'start'}
						{busy}
						{run}
					/>
				</div>
				<ServiceDetails {service} />
				<Button href={href(page)} variant="link" class="tap self-start px-0">
					{m.service_dialog_page()}
				</Button>
			{/snippet}
		</ServiceActionRunner>
	{:else}
		<DialogLoading {failed} />
	{/if}
</ViewDialog>
