<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import BellIcon from '@lucide/svelte/icons/bell';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RotateCwIcon from '@lucide/svelte/icons/rotate-cw';
	import SendIcon from '@lucide/svelte/icons/send';
	import Trash2Icon from '@lucide/svelte/icons/trash';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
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
			<Table.Root aria-label={m.notif_channels_table()} data-testid="channels-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.notif_col_channel()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.notif_col_severity()}</Table.Head>
						<Table.Head>{m.notif_col_enabled()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.notif_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each channels as c (c.id)}
						{@const state = deliveryState(c)}
						{@const KindIcon = channelKindIcons[c.kind]}
						<Table.Row data-testid="channel-row" data-name={c.name} data-kind={c.kind}>
							<Table.Cell class="whitespace-normal">
								<div class="flex min-w-0 flex-col gap-1.5">
									<RowTitle name={c.name}>
										<Badge variant="outline">
											<KindIcon />{channelKindLabels[c.kind]()}
										</Badge>
										{#if state !== 'idle' && state !== 'ok'}
											<StatusBadge tone={deliveryTone(state)} text={deliveryText(state, c)} />
										{/if}
									</RowTitle>
									{#if c.lastError && state !== 'ok'}
										<span
											class="text-sm break-words text-muted-foreground"
											data-testid="channel-error"
										>
											{m.notif_last_error({ error: c.lastError })}
										</span>
									{/if}
								</div>
							</Table.Cell>
							<Table.Cell class="hidden text-sm whitespace-nowrap sm:table-cell">
								{severityLabels[c.minSeverity]()}
							</Table.Cell>
							<Table.Cell>
								<Switch
									bind:checked={() => c.enabled, (v) => void toggle(c, v)}
									disabled={busyId === c.id}
									aria-label={m.notif_channel_enabled_label({ name: c.name })}
								/>
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="outline"
												size="icon"
												class="tap"
												aria-label={m.notif_channel_menu({ name: c.name })}
											>
												<EllipsisIcon />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end" class="w-auto min-w-44">
										<DropdownMenu.Item class="tap whitespace-nowrap" onSelect={() => void test(c)}>
											<SendIcon />{m.notif_channel_test()}
										</DropdownMenu.Item>
										{#if c.pending + c.dead > 0}
											<DropdownMenu.Item
												class="tap whitespace-nowrap"
												onSelect={() => void retry(c)}
											>
												<RotateCwIcon />{m.notif_channel_retry()}
											</DropdownMenu.Item>
										{/if}
										<DropdownMenu.Item
											class="tap whitespace-nowrap"
											onSelect={() => (active = { kind: 'edit', id: c.id })}
										>
											<PencilIcon />{m.notif_channel_edit()}
										</DropdownMenu.Item>
										<DropdownMenu.Item
											class="tap whitespace-nowrap text-destructive"
											onSelect={() =>
												(active = { kind: 'delete', id: c.id, name: c.name, pending: c.pending })}
										>
											<Trash2Icon />{m.notif_channel_delete()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
