<script lang="ts">
	import JournalLog from '#lib/components/journal/JournalLog.svelte';
	import ServiceDetails from '#lib/components/service/ServiceDetails.svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes } from '#lib/format.js';
	import { clearedText } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import { stateLabel } from '#lib/service-labels.js';
	import { activeTone, isProtectedUnit } from '#lib/services.js';
	import { live } from '#lib/live.svelte.js';
	import type { PageProps } from './$types';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { data }: PageProps = $props();
	// the state follows the unit while the page is open: an action's answer, a crash a moment later
	const service = $derived(data.service ? live.unit(data.name, data.service) : null);

	const backHref = $derived(href('/server?tab=services'));
	const journalHref = $derived(
		`${href('/server')}?${new SvelteURLSearchParams({ tab: 'journal', unit: data.name })}`
	);
</script>

<PageTitle section={`${data.name} · ${m.nav_services()}`} />

<!-- another record on the same route starts its parts over: nothing of the one before stays -->
{#key data.name}
	<ServiceActionRunner>
		{#snippet children(run, busy)}
			<PageHeader back={backHref} title={data.name}>
				{#snippet badges()}
					{#if service}
						<StatusBadge tone={activeTone(service.active)} text={stateLabel(service.active)} />
					{/if}
				{/snippet}
			</PageHeader>

			{#if !data.agentUp}
				<AgentDownAlert path={data.socketPath} />
			{:else if service}
				{#if isProtectedUnit(data.name)}
					<Muted>{m.services_protected_hint()}</Muted>
				{/if}
				<SectionCard title={m.services_detail_title()}>
					{#snippet tools()}
						<RefreshButton scope="service" />
						<ServiceActionMenu
							name={data.name}
							active={service.active}
							enabled={service.enabled}
							primary="restart"
							compact
							{busy}
							{run}
						/>
					{/snippet}
					<ServiceDetails {service} />
				</SectionCard>
				<SectionCard
					title={m.services_detail_journal_title()}
					description={m.services_detail_journal_description({ count: data.journal.length })}
					layout="stack"
				>
					{#snippet tools()}
						<RefreshButton scope="service" />
						<ConfirmForm
							action="?/journalClear"
							iconComponent={EraserIcon}
							label={m.journal_clear()}
							title={m.journal_clear_title()}
							description={m.journal_clear_desc({
								size: data.journalBytes === null ? '?' : formatBytes(data.journalBytes)
							})}
							confirmLabel={m.journal_clear_confirm()}
							done={clearedText}
						/>
					{/snippet}

					<JournalLog
						entries={data.journal}
						unit={data.name}
						id="service-journal-live"
						logClass="h-96 max-h-[60vh]"
					/>
					<div>
						<Button href={journalHref} variant="secondary" class="tap">
							{m.services_detail_journal_open()}
						</Button>
					</div>
				</SectionCard>
			{/if}
		{/snippet}
	</ServiceActionRunner>
{/key}
