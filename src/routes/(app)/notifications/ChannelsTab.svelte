<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import BellIcon from '@lucide/svelte/icons/bell';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SendIcon from '@lucide/svelte/icons/send';
	import Trash2Icon from '@lucide/svelte/icons/trash';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { deliveryState, deliveryTone, type ActiveNotice } from '#lib/notifications.js';
	import { channelKindIcons } from '#lib/notification-icons.js';
	import { channelKindLabels, deliveryText, severityLabels } from '#lib/notification-labels.js';
	import { postAction } from '#lib/post-action.js';
	import type { ChannelView } from '#lib/server/notification-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';

	let { channels, active = $bindable(null) }: { channels: ChannelView[]; active: ActiveNotice } =
		$props();

	const act = (name: string): string => actionUrl(page.url.search, name);
	let busyId = $state<string | null>(null);

	async function run(c: ChannelView, name: string, fields: Record<string, string> = {}) {
		busyId = c.id;
		const r = await postAction(act(name), { id: c.id, ...fields });
		busyId = null;
		return r;
	}
	async function toggle(c: ChannelView, value: boolean): Promise<void> {
		const r = await run(c, 'channelFlag', { value: String(value) });
		if (r.ok)
			toast.success(
				value
					? m.notif_channel_enabled({ name: c.name })
					: m.notif_channel_disabled({ name: c.name })
			);
		else toast.error(r.error);
	}
	async function test(c: ChannelView): Promise<void> {
		const r = await run(c, 'channelTest');
		if (r.ok) toast.success(m.notif_test_sent({ kind: channelKindLabels[c.kind]() }));
		else toast.error(r.error);
	}
	async function retry(c: ChannelView): Promise<void> {
		const r = await run(c, 'channelRetry');
		if (r.ok) toast.success(m.notif_retry_done({ name: c.name, count: Number(r.data.count) }));
		else toast.error(r.error);
	}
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
	</RowTitle>
	{#if c.lastError && state !== 'ok'}
		<span class="text-sm break-words text-muted-foreground" data-testid="channel-error">
			{m.notif_last_error({ error: c.lastError })}
		</span>
	{/if}
{/snippet}

{#snippet enabledCell(c: ChannelView)}
	<Switch
		bind:checked={() => c.enabled, (v) => void toggle(c, v)}
		disabled={busyId === c.id}
		aria-label={m.notif_channel_enabled_label({ name: c.name })}
	/>
{/snippet}

<Card.Root>
	<ListHeader title={m.notif_channels_title()} description={m.notif_channels_desc()}>
		<RefreshButton scope="notifications" />
		{#if channels.length > 0}
			<AddButton label={m.notif_channel_add()} onclick={() => (active = { kind: 'add' })} />
		{/if}
	</ListHeader>
	<Card.Content>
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
						{/if}
						<RowMenuItem
							icon={PencilIcon}
							label={m.notif_channel_edit()}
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
	</Card.Content>
</Card.Root>
