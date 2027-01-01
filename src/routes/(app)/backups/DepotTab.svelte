<script lang="ts">
	// Backups › Backup service: this server keeps the backups of others.
	import ArchiveIcon from '@lucide/svelte/icons/archive';
	import GaugeIcon from '@lucide/svelte/icons/gauge';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import ServerIcon from '@lucide/svelte/icons/server';
	import TrashIcon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { act } from '#lib/action-url.js';
	import type { DepotState, DepotView } from '#lib/depot.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import DepotClientDialog from './DepotClientDialog.svelte';
	import DepotCodeDialog from './DepotCodeDialog.svelte';
	import DepotSetupDialog from './DepotSetupDialog.svelte';

	let { depot }: { depot: DepotView } = $props();

	type Client = DepotView['clients'][number];
	type Active =
		| { kind: 'setup' }
		| { kind: 'client'; client: Client | null }
		| { kind: 'code'; user: string; name: string }
		| { kind: 'removeClient'; client: Client }
		| { kind: 'power'; on: boolean }
		| { kind: 'remove' }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let removeData = $state(false);
	let jobId = $state<string | null>(null);
	/** The server just added: its code is shown once it runs. */
	let added: { job: string; user: string } | null = null;
	const follow = (id: string): void => void (jobId = id);
	const verbs = new RowActions();

	const stateLabels: Record<DepotState, () => string> = {
		off: m.mail_state_off,
		running: m.mail_state_running,
		starting: m.mail_state_starting,
		unhealthy: m.mail_state_unhealthy,
		stopped: m.mail_state_stopped,
		unknown: m.mail_state_unknown
	};
	const service = $derived(depot.service);
	const usedText = (c: Client): string => {
		const used = c.usedBytes === null ? m.depot_not_looked() : formatBytes(c.usedBytes);
		if (c.maxBytes === null) return used;
		const max = formatBytes(c.maxBytes);
		return c.usedBytes === null ? m.depot_not_looked_of({ max }) : m.depot_used_of({ used, max });
	};
	/** Why no server can be added now. */
	const closed = $derived(
		!service || service.leaving
			? m.depot_closed_leaving()
			: !service.enabled
				? m.depot_closed_off()
				: !service.address
					? m.depot_closed_address()
					: null
	);
	const lastText = (c: Client): string =>
		c.lastBackupAt ? formatDateTime(c.lastBackupAt) : m.backup_stat_never();
	const ask = (next: Active): void => {
		removeData = false;
		active = next;
	};
</script>

{#snippet nameCell(c: Client)}
	<div class="font-medium break-words">{c.name}</div>
	<code class="text-sm text-muted-foreground">{c.user}</code>
	{#if c.leaving}<div class="pt-1 text-sm text-destructive">{m.depot_leaving()}</div>{/if}
	<div class="grid pt-1 sm:hidden">
		<Muted as="span">{m.depot_line_used({ used: usedText(c) })}</Muted>
		<Muted as="span">{m.depot_line_last({ last: lastText(c) })}</Muted>
	</div>
{/snippet}

{#if depot.dockerReady === false}
	<Notice tone="warn" title={m.db_error_no_docker()}>
		<a class="underline underline-offset-4" href={href('/docker')}>{m.nav_docker()}</a>
	</Notice>
{/if}

{#if !service}
	<SectionCard title={m.depot_title()} icon={ArchiveIcon} description={m.depot_desc()}>
		<EmptyState icon={ArchiveIcon} title={m.depot_empty_title()} description={m.depot_empty_desc()}>
			{#snippet action()}
				<Button
					class="tap"
					disabled={depot.dockerReady === false}
					onclick={() => ask({ kind: 'setup' })}
				>
					{m.depot_setup()}
				</Button>
			{/snippet}
		</EmptyState>
	</SectionCard>
{:else}
	<SectionCard
		title={m.depot_title()}
		icon={ArchiveIcon}
		description={m.depot_desc()}
		layout="rows"
		data-testid="depot-service"
	>
		{#snippet tools()}<RefreshButton scope="backups" />{/snippet}
		{#if service.leaving}
			<Notice tone="err" title={m.depot_leaving_title()} testid="depot-leaving">
				{m.depot_leaving_desc()}
			</Notice>
		{:else}
			<SwitchRow
				label={m.depot_enabled()}
				description={m.depot_enabled_desc()}
				checked={service.enabled}
				onchange={(on: boolean) => ask({ kind: 'power', on })}
			/>
		{/if}
		<KeyValue
			items={[
				{ label: m.mail_state(), value: stateLabels[service.state]() },
				{ label: m.depot_address(), value: service.address ?? m.depot_address_none(), mono: true },
				{ label: m.depot_folder(), value: service.folder, mono: true }
			]}
		/>
		{#if service.state === 'stopped' && !service.leaving}
			<Notice tone="err" title={m.depot_stopped_title()} testid="depot-stopped">
				{m.depot_stopped_desc()}
				<div class="mt-2">
					<Button variant="secondary" class="tap" onclick={() => ask({ kind: 'power', on: true })}>
						{m.depot_restart()}
					</Button>
				</div>
			</Notice>
		{/if}
		{#if !service.address && !service.leaving}
			<Notice tone="err" title={m.depot_no_address_title()} testid="depot-no-address">
				{m.depot_no_address_desc()}
				<a class="underline underline-offset-4" href={href('/sites')}>{m.nav_sites()}</a>
			</Notice>
		{/if}
		{#if service.siteId}
			<SettingRow label={m.depot_site_row()} description={m.depot_site_row_desc()}>
				{#snippet control()}
					<Button variant="secondary" class="tap" href={href(`/sites/${service.siteId}`)}>
						{m.depot_site_open()}
					</Button>
				{/snippet}
			</SettingRow>
		{/if}
		<SettingRow label={m.depot_remove_row()} description={m.depot_remove_row_desc()}>
			{#snippet control()}
				<Button variant="destructive" class="tap" onclick={() => ask({ kind: 'remove' })}>
					{m.mail_remove()}
				</Button>
			{/snippet}
		</SettingRow>
	</SectionCard>

	<SectionCard
		title={m.depot_clients_title()}
		icon={ServerIcon}
		description={m.depot_clients_desc()}
	>
		{#snippet tools()}
			<RefreshButton scope="backups" />
			<AddButton
				label={m.depot_add()}
				disabled={closed !== null}
				onclick={() => ask({ kind: 'client', client: null })}
			/>
			{#if depot.clients.length}
				<HeaderIconButton
					label={m.depot_look()}
					icon={GaugeIcon}
					loading={verbs.busy('depotLook')}
					onclick={() => void verbs.run('depotLook', {}, () => m.depot_look_done())}
				/>
			{/if}
		{/snippet}
		<RecordTable
			label={m.depot_clients_title()}
			testid="depot-clients"
			items={depot.clients}
			empty={{
				icon: ServerIcon,
				title: m.depot_clients_empty_title(),
				description: closed ?? m.depot_clients_empty_desc()
			}}
			rowKey={(c: Client) => c.user}
			row={(c: Client) => ({ 'data-testid': 'depot-client', 'data-name': c.name })}
			columns={[
				{ label: m.depot_name(), main: true, wrap: true, cell: nameCell },
				{ label: m.depot_col_used(), hideBelow: 'sm', text: usedText },
				{ label: m.backup_stat_last(), hideBelow: 'sm', text: lastText },
				{
					label: m.depot_col_keep(),
					hideBelow: 'lg',
					text: (c: Client) => m.depot_days({ days: c.keepDays })
				}
			]}
		>
			{#snippet actions(c: Client)}
				<RowMenu label={m.backup_repo_menu({ name: c.name })}>
					{#if !c.leaving}
						<RowMenuItem
							icon={KeyRoundIcon}
							label={m.depot_code_open()}
							onselect={() => ask({ kind: 'code', user: c.user, name: c.name })}
						/>
						<RowMenuItem
							icon={PencilIcon}
							label={m.depot_edit()}
							onselect={() => ask({ kind: 'client', client: c })}
						/>
					{/if}
					<RowMenuItem
						icon={TrashIcon}
						label={m.depot_remove_client()}
						danger
						onselect={() => ask({ kind: 'removeClient', client: c })}
					/>
				</RowMenu>
			{/snippet}
		</RecordTable>
	</SectionCard>
{/if}

{#if active?.kind === 'setup'}
	<DepotSetupDialog bind:open={dialogs.setup.open} dnsReady={depot.dns} onjob={follow} />
{:else if active?.kind === 'client'}
	<DepotClientDialog
		bind:open={dialogs.client.open}
		client={active.client}
		onjob={(id: string, user: string | null) => {
			added = user ? { job: id, user } : null;
			follow(id);
		}}
	/>
{:else if active?.kind === 'code'}
	<DepotCodeDialog bind:open={dialogs.code.open} user={active.user} name={active.name} />
{:else if active?.kind === 'power'}
	{@const on = active.on}
	<FormDialog
		bind:open={dialogs.power.open}
		danger={!on}
		title={on ? m.depot_on_title() : m.depot_off_title()}
		description={on ? m.depot_on_desc() : m.depot_off_desc()}
		action={act('depotSwitch')}
		fields={{ on: String(on) }}
		submitLabel={on ? m.mail_on_submit() : m.mail_off_submit()}
		onjob={follow}
	/>
{:else if active?.kind === 'removeClient' || active?.kind === 'remove'}
	{@const client = active.kind === 'removeClient' ? active.client : null}
	<FormDialog
		bind:open={() => active !== null, (v) => void (v || (active = null))}
		danger
		title={client ? m.depot_remove_client_title({ name: client.name }) : m.depot_remove_title()}
		description={client
			? m.depot_remove_client_desc({ name: client.name })
			: m.depot_remove_desc({ count: depot.clients.length })}
		action={act(client ? 'depotRemoveClient' : 'depotRemove')}
		fields={client ? { user: client.user } : {}}
		submitLabel={client ? m.depot_remove_client_submit() : m.depot_remove_submit()}
		onjob={follow}
	>
		<SwitchField
			id="depot-remove-data"
			name="removeData"
			values={['true', 'false']}
			label={m.depot_remove_data()}
			help={removeData ? m.depot_remove_data_on() : m.depot_remove_data_off()}
			bind:checked={removeData}
		/>
	</FormDialog>
{/if}

<JobDialog
	bind:jobId
	title={m.jobkind_depot()}
	onend={(ok: boolean) => {
		// its window may have been closed before its end: another job's end shows no code of it
		const user = added?.job === jobId ? added.user : null;
		added = null;
		if (!ok || !user) return;
		const c = depot.clients.find((x) => x.user === user);
		jobId = null;
		active = { kind: 'code', user, name: c?.name ?? user };
	}}
/>
