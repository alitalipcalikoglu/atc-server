<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import AgentDownAlert from '#lib/components/app/AgentDownAlert.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ServiceActionMenu from '#lib/components/app/ServiceActionMenu.svelte';
	import ServiceActionRunner from '#lib/components/app/ServiceActionRunner.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { toLogRow } from '#lib/journal.js';
	import { reportLogClear } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import { enabledLabel, resultLabel, stateLabel } from '#lib/service-labels.js';
	import { activeTone, isProtectedUnit } from '#lib/services.js';
	import type { PageProps } from './$types';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import ListHeader from '#lib/components/app/ListHeader.svelte';

	let { data }: PageProps = $props();

	const backHref = $derived(resolve(localizeHref('/services') as ResolvablePath));
	const journalHref = $derived(
		`${resolve(localizeHref('/services') as ResolvablePath)}?${new SvelteURLSearchParams({ tab: 'journal', unit: data.name })}`
	);
	const dash = '—';
	const rows = $derived(data.journal.map((e, i) => toLogRow(e, i)));
	const items = $derived(
		data.service
			? [
					{ label: m.services_detail_description(), value: data.service.description || dash },
					{ label: m.services_detail_load(), value: data.service.load, mono: true },
					{ label: m.services_detail_active(), value: stateLabel(data.service.active) },
					{ label: m.services_detail_sub(), value: data.service.sub, mono: true },
					{ label: m.services_detail_enabled(), value: enabledLabel(data.service.enabled) },
					{
						label: m.services_detail_pid(),
						value: data.service.mainPid > 0 ? String(data.service.mainPid) : dash,
						mono: true
					},
					{
						label: m.services_detail_started(),
						value: data.service.startedAt ? formatDateTime(data.service.startedAt) : dash
					},
					{
						label: m.services_detail_memory(),
						value: data.service.memoryBytes === null ? dash : formatBytes(data.service.memoryBytes)
					},
					{
						label: m.services_detail_cpu(),
						value: data.service.cpuNs === null ? dash : `${(data.service.cpuNs / 1e9).toFixed(1)} s`
					},
					{ label: m.services_detail_restarts(), value: String(data.service.restarts) },
					{
						label: m.services_detail_fragment(),
						value: data.service.fragmentPath || dash,
						mono: true
					},
					{ label: m.services_detail_result(), value: resultLabel(data.service.result) }
				]
			: []
	);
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
				<p class="text-sm text-muted-foreground">{m.services_protected_hint()}</p>
			{/if}
			<Card.Root>
				<ListHeader title={m.services_detail_title()}>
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
				</ListHeader>
				<Card.Content><KeyValue {items} /></Card.Content>
			</Card.Root>
			<Card.Root>
				<ListHeader
					title={m.services_detail_journal_title()}
					description={m.services_detail_journal_description({ count: rows.length })}
				>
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
						onresult={reportLogClear}
					/>
				</ListHeader>
				<Card.Content class="flex flex-col gap-4">
					{#if rows.length === 0}
						<EmptyState
							title={m.journal_empty_title()}
							description={m.journal_empty_description()}
						/>
					{:else}
						<LogView {rows} follow label={m.journal_list_label()} class="max-h-96" />
					{/if}
					<div>
						<Button href={journalHref} variant="secondary" class="tap">
							{m.services_detail_journal_open()}
						</Button>
					</div>
				</Card.Content>
			</Card.Root>
		{/if}
	{/snippet}
</ServiceActionRunner>
