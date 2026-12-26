<script lang="ts">
	import BellIcon from '@lucide/svelte/icons/bell';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SendIcon from '@lucide/svelte/icons/send';
	import Trash2Icon from '@lucide/svelte/icons/trash';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { deliveryState, deliveryTone, type ActiveNotice } from '#lib/notifications.js';
	import { channelKindIcons } from '#lib/notification-icons.js';
	import { channelKindLabels, deliveryText, severityLabels } from '#lib/notification-labels.js';
	import type { ChannelView } from '#lib/server/notify/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchControl from '#lib/components/app/SwitchControl.svelte';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let { channels, active = $bindable(null) }: { channels: ChannelView[]; active: ActiveNotice } =
		$props();

	const verbs = new RowActions();
	const test = (c: ChannelView) =>
		verbs.run(
			'channelTest',
			{ id: c.id },
			() => m.notif_test_sent({ kind: channelKindLabels[c.kind]() }),
			{ key: c.id }
		);
	const retry = (c: ChannelView) =>
		verbs.run(
			'channelRetry',
			{ id: c.id },
			(data) => m.notif_retry_done({ name: c.name, count: Number(data.count) }),
			{ key: c.id }
		);
</script>

{#snippet channelCell(c: ChannelView)}
	{@const state = deliveryState(c)}
	{@const KindIcon = channelKindIcons[c.kind]}
	<RowTitle name={c.name}>
		<Badge variant="outline">
			<KindIcon />{channelKindLabels[c.kind]()}
		</Badge>
		{#if state !== 'idle' && state !== 'ok'}
			<StatusBadge tone={deliveryTone(state)} text={deliveryText(state, c)} />
		{/if}
		{#if c.kindsDamaged}
			<StatusBadge tone="err" text={m.notif_channel_filter_damaged_badge()} />
		{/if}
	</RowTitle>
	{#if c.kindsDamaged}
		<span class="text-sm break-words text-muted-foreground" data-testid="channel-filter-damaged">
			{m.notif_channel_filter_damaged()}
		</span>
	{/if}
	{#if c.lastError && state !== 'ok'}
		<span class="text-sm break-words text-muted-foreground" data-testid="channel-error">
			{m.notif_last_error({ error: c.lastError })}
		</span>
	{/if}
{/snippet}

{#snippet enabledCell(c: ChannelView)}
	<SwitchControl
		checked={c.enabled}
		disabled={verbs.busy(c.id)}
		label={m.notif_channel_enabled_label({ name: c.name })}
		live={{
			action: 'channelFlag',
			fields: (on) => ({ id: c.id, value: String(on) }),
			done: (on) =>
				on ? m.notif_channel_enabled({ name: c.name }) : m.notif_channel_disabled({ name: c.name })
		}}
	/>
{/snippet}

<SectionCard title={m.notif_channels_title()} description={m.notif_channels_desc()}>
	{#snippet tools()}
		<RefreshButton scope="notifications" />
		{#if channels.length > 0}
			<AddButton label={m.notif_channel_add()} onclick={() => (active = { kind: 'add' })} />
		{/if}
	{/snippet}

	{#if channels.length === 0}
		<div data-testid="no-channels">
			<EmptyState
				icon={BellIcon}
				title={m.notif_channels_empty_title()}
				description={m.notif_channels_empty_desc()}
			>
				{#snippet action()}
					<Button class="tap" onclick={() => (active = { kind: 'add' })}>
						{m.notif_channel_add()}
					</Button>
				{/snippet}
			</EmptyState>
		</div>
	{:else}
		<RecordTable
			label={m.notif_channels_table()}
			testid="channels-table"
			items={channels}
			rowKey={(c: ChannelView) => c.id}
			row={(c: ChannelView) => ({
				'data-testid': 'channel-row',
				'data-name': c.name,
				'data-kind': c.kind
			})}
			columns={[
				{ label: m.notif_col_channel(), main: true, wrap: true, cell: channelCell },
				{
					label: m.notif_col_severity(),
					hideBelow: 'sm',
					text: (c: ChannelView) => severityLabels[c.minSeverity]()
				},
				{ label: m.notif_col_enabled(), cell: enabledCell }
			]}
		>
			{#snippet actions(c: ChannelView)}
				<RowMenu label={m.notif_channel_menu({ name: c.name })}>
					<RowMenuItem
						icon={SendIcon}
						label={m.notif_channel_test()}
						onselect={() => void test(c)}
					/>
					{#if c.pending + c.dead > 0}
						<RowMenuItem
							icon={RotateCwIcon}
							label={m.notif_channel_retry()}
							onselect={() => void retry(c)}
						/>
						<RowMenuItem
							icon={EraserIcon}
							label={m.notif_channel_clear()}
							danger
							onselect={() =>
								(active = {
									kind: 'clear',
									id: c.id,
									name: c.name,
									pending: c.pending,
									dead: c.dead
								})}
						/>
					{/if}
					<RowMenuItem
						icon={PencilIcon}
						label={m.action_edit()}
						onselect={() => (active = { kind: 'edit', id: c.id })}
					/>
					<RowMenuItem
						icon={Trash2Icon}
						label={m.notif_channel_delete()}
						danger
						onselect={() =>
							(active = { kind: 'delete', id: c.id, name: c.name, pending: c.pending })}
					/>
				</RowMenu>
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>
