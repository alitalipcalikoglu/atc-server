<script lang="ts">
	import ServiceDetails from '#lib/components/service/ServiceDetails.svelte';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes } from '#lib/format.js';
	import { toLogRow } from '#lib/journal.js';
	import { clearedText } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import { stateLabel } from '#lib/service-labels.js';
	import { activeTone, isProtectedUnit } from '#lib/services.js';
	import type { PageProps } from './$types';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { data }: PageProps = $props();

	const backHref = $derived(href('/services'));
	const journalHref = $derived(
		`${href('/services')}?${new SvelteURLSearchParams({ tab: 'journal', unit: data.name })}`
	);
	const rows = $derived(data.journal.map((e, i) => toLogRow(e, i)));
</script>

<PageTitle section={`${data.name} · ${m.nav_services()}`} />

<ServiceActionRunner>
	{#snippet children(run, busy)}
		<PageHeader back={backHref} title={data.name}>
			{#snippet badges()}
				{#if data.service}
					<StatusBadge
						tone={activeTone(data.service.active)}
						text={stateLabel(data.service.active)}
					/>
				{/if}
			{/snippet}
		</PageHeader>

		{#if !data.agentUp}
			<AgentDownAlert path={data.socketPath} />
		{:else if data.service}
			{#if isProtectedUnit(data.name)}
				<Muted>{m.services_protected_hint()}</Muted>
			{/if}
			<SectionCard title={m.services_detail_title()}>
				{#snippet tools()}
					<RefreshButton scope="service" />
					<ServiceActionMenu
						name={data.name}
						active={data.service.active}
						enabled={data.service.enabled}
						primary="restart"
						compact
						{busy}
						{run}
					/>
				{/snippet}
				<ServiceDetails service={data.service} />
			</SectionCard>
			<SectionCard
				title={m.services_detail_journal_title()}
				description={m.services_detail_journal_description({ count: rows.length })}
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

				{#if rows.length === 0}
					<EmptyState title={m.journal_empty_title()} description={m.journal_empty_description()} />
				{:else}
					<LogView {rows} follow label={m.journal_list_label()} class="max-h-96" />
				{/if}
				<div>
					<Button href={journalHref} variant="secondary" class="tap">
						{m.services_detail_journal_open()}
					</Button>
				</div>
			</SectionCard>
		{/if}
	{/snippet}
</ServiceActionRunner>
