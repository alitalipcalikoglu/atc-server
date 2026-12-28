<script lang="ts">
	import { mayChange } from '#lib/may-change.js';
	import BellIcon from '@lucide/svelte/icons/bell';
	import BellOffIcon from '@lucide/svelte/icons/bell-off';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		SEVERITY_FILTERS,
		severityTone,
		type ActiveNotice,
		type SeverityFilter
	} from '#lib/notifications.js';
	import {
		eventKindLabels,
		eventStateLabels,
		severityFilterLabels,
		severityLabels
	} from '#lib/notification-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import type { EventView } from '#lib/server/notify/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import FlaskConicalIcon from '@lucide/svelte/icons/flask-conical';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { href } from '#lib/href.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		events,
		severity,
		active = $bindable(null)
	}: {
		events: { open: EventView[]; recent: EventView[]; clearable: number };
		severity: SeverityFilter;
		active: ActiveNotice;
	} = $props();

	const filterHref = (f: SeverityFilter) =>
		href(f === 'all' ? '/notifications?tab=events' : `/notifications?tab=events&severity=${f}`);
	const verbs = new RowActions();
	const markResolved = (e: EventView) =>
		verbs.run(
			'eventResolve',
			{ id: String(e.id) },
			() => m.notif_event_resolved({ title: e.title }),
			{ key: String(e.id) }
		);
	const silence = (e: EventView) =>
		verbs.run(
			'eventSilence',
			{ id: String(e.id), on: String(!e.silenced) },
			() =>
				e.silenced
					? m.notif_event_unsilenced({ title: e.title })
					: m.notif_event_silenced({ title: e.title }),
			{ key: String(e.id) }
		);
	const delivered = (e: EventView): string =>
		e.delivery ? `${e.delivery.sent}/${e.delivery.queued}` : '-';
</script>

{#snippet eventCell(e: EventView)}
	<span class="font-medium break-words">{e.title}</span>
	<Muted as="span">
		{eventKindLabels[e.kind]()} · {formatDateTime(e.firedAt)}
	</Muted>
{/snippet}

{#snippet openCell(e: EventView)}
	<span class="font-medium break-words">{e.title}</span>
	{#if e.body}
		<span class="text-sm break-words text-muted-foreground">{e.body}</span>
	{/if}
	<Muted as="span">
		{eventKindLabels[e.kind]()} · {m.notif_since({ time: formatDateTime(e.firedAt) })}
	</Muted>
{/snippet}

{#snippet severityShortCell(e: EventView)}
	<div class="flex flex-wrap items-center gap-1.5">
		<StatusBadge tone={severityTone(e.severity)} text={severityLabels[e.severity]()} />
		{#if e.silenced && e.state === 'firing'}
			<StatusBadge tone="muted" text={m.notif_silenced()} />
		{/if}
	</div>
{/snippet}

<FilterTabs
	value={severity}
	options={SEVERITY_FILTERS.map((f) => ({ value: f, label: severityFilterLabels[f]() }))}
	label={m.notif_filter_label()}
	href={filterHref}
/>

<SectionCard title={m.notif_open_title()} description={m.notif_open_desc()}>
	{#snippet tools()}
		<RefreshButton scope="notifications" />
	{/snippet}
	<RecordTable
		label={m.notif_open_title()}
		testid="open-events"
		items={events.open}
		empty={{ icon: BellIcon, title: m.notif_open_empty() }}
		rowKey={(e: EventView) => e.id}
		row={(e: EventView) => ({ 'data-testid': 'open-event', 'data-severity': e.severity })}
		columns={[
			{ label: m.notif_col_event(), main: true, wrap: true, cell: openCell },
			{ label: m.notif_col_severity_short(), cell: severityShortCell }
		]}
	>
		{#snippet actions(e: EventView)}
			<RowIconButton
				icon={e.silenced ? BellIcon : BellOffIcon}
				label={e.silenced
					? m.notif_event_unsilence({ title: e.title })
					: m.notif_event_silence({ title: e.title })}
				disabled={verbs.busy(String(e.id))}
				onclick={() => void silence(e)}
			/>
			{#if mayChange()}
				<Button
					variant="outline"
					disabled={verbs.busy(String(e.id))}
					onclick={() => void markResolved(e)}
				>
					{m.notif_event_resolve()}
				</Button>
			{/if}
		{/snippet}
	</RecordTable>
</SectionCard>

<SectionCard title={m.notif_recent_title()} description={m.notif_recent_desc({ count: 50 })}>
	{#snippet tools()}
		<RefreshButton scope="notifications" />
		<HeaderIconButton
			label={m.notif_test_event_open()}
			icon={FlaskConicalIcon}
			onclick={() => (active = { kind: 'testEvent' })}
		/>
		{#if events.clearable > 0}
			<ConfirmForm
				action="?tab=events&/eventsClear"
				iconComponent={EraserIcon}
				label={m.notif_events_clear()}
				title={m.notif_events_clear_title()}
				description={m.notif_events_clear_desc({ count: events.clearable })}
				confirmLabel={m.notif_events_clear_confirm()}
				done={(data: Record<string, unknown>) =>
					m.notif_events_cleared({ count: Number(data.deleted ?? 0) })}
			/>
		{/if}
	{/snippet}

	<RecordTable
		label={m.notif_recent_table()}
		testid="recent-events"
		items={events.recent}
		empty={{ icon: BellIcon, title: m.notif_recent_empty() }}
		rowKey={(e: EventView) => e.id}
		row={(e: EventView) => ({
			'data-testid': 'recent-event',
			'data-kind': e.kind,
			'data-state': e.state
		})}
		columns={[
			{ label: m.notif_col_event(), main: true, wrap: true, cell: eventCell },
			{ label: m.notif_col_severity_short(), cell: severityShortCell },
			{
				label: m.notif_col_state(),
				hideBelow: 'sm',
				text: (e: EventView) => eventStateLabels[e.state]()
			},
			{ label: m.notif_col_delivered(), hideBelow: 'md', text: (e: EventView) => delivered(e) }
		]}
	/>
</SectionCard>
