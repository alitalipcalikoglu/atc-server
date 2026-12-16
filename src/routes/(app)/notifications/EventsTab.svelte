<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import BellIcon from '@lucide/svelte/icons/bell';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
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
	import { postAction } from '#lib/post-action.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { EventView } from '#lib/server/notification-view.js';
	import type { ActionOutcome } from '#lib/services.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import FlaskConicalIcon from '@lucide/svelte/icons/flask-conical';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import FilterTabs from '#lib/components/app/FilterTabs.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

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
		resolve(
			localizeHref(
				f === 'all' ? '/notifications?tab=events' : `/notifications?tab=events&severity=${f}`
			) as ResolvablePath
		);
	let busyId = $state<number | null>(null);
	async function markResolved(e: EventView): Promise<void> {
		busyId = e.id;
		const r = await postAction(actionUrl(page.url.search, 'eventResolve'), { id: String(e.id) });
		busyId = null;
		if (r.ok) toast.success(m.notif_event_resolved({ title: e.title }));
		else toast.error(r.error);
	}
	const delivered = (e: EventView): string =>
		e.delivery ? `${e.delivery.sent}/${e.delivery.queued}` : '-';
</script>

{#snippet eventCell(e: EventView)}
	<span class="font-medium break-words">{e.title}</span>
	<span class="text-sm text-muted-foreground">
		{eventKindLabels[e.kind]()} · {formatDateTime(e.firedAt)}
	</span>
{/snippet}

{#snippet severityShortCell(e: EventView)}
	<StatusBadge tone={severityTone(e.severity)} text={severityLabels[e.severity]()} />
{/snippet}

<FilterTabs
	value={severity}
	options={SEVERITY_FILTERS.map((f) => ({ value: f, label: severityFilterLabels[f]() }))}
	label={m.notif_filter_label()}
	href={filterHref}
/>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.notif_open_title()}</h2></Card.Title>
		<Card.Description>{m.notif_open_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if events.open.length === 0}
			<div data-testid="no-open-events">
				<EmptyState icon={BellIcon} title={m.notif_open_empty()} />
			</div>
		{:else}
			<div class="divide-y" data-testid="open-events">
				{#each events.open as e (e.id)}
					<div
						class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
						data-testid="open-event"
						data-severity={e.severity}
					>
						<div class="flex min-w-0 flex-1 basis-64 flex-col gap-1">
							<div class="flex flex-wrap items-center gap-2">
								<StatusBadge tone={severityTone(e.severity)} text={severityLabels[e.severity]()} />
								<span class="text-sm text-muted-foreground">{eventKindLabels[e.kind]()}</span>
							</div>
							<div class="font-medium break-words">{e.title}</div>
							{#if e.body}
								<div class="text-sm break-words text-muted-foreground">{e.body}</div>
							{/if}
							<div class="text-sm text-muted-foreground">
								{m.notif_since({ time: formatDateTime(e.firedAt) })}
							</div>
						</div>
						<Button
							variant="outline"
							class="tap"
							disabled={busyId === e.id}
							onclick={() => void markResolved(e)}
						>
							{m.notif_event_resolve()}
						</Button>
					</div>
				{/each}
			</div>
		{/if}
	</Card.Content>
</Card.Root>

<Card.Root>
	<ListHeader title={m.notif_recent_title()} description={m.notif_recent_desc({ count: 50 })}>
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
				onresult={(r: ActionOutcome) => {
					if (r.type === 'success' && r.data?.ok)
						toast.success(m.notif_events_cleared({ count: Number(r.data.deleted ?? 0) }));
					else if (r.type === 'success' && typeof r.data?.error === 'string')
						toast.error(r.data.error);
				}}
			/>
		{/if}
	</ListHeader>
	<Card.Content>
		{#if events.recent.length === 0}
			<EmptyState icon={BellIcon} title={m.notif_recent_empty()} />
		{:else}
			<RecordTable
				label={m.notif_recent_table()}
				testid="recent-events"
				items={events.recent}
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
		{/if}
	</Card.Content>
</Card.Root>
