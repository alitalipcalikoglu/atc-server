<script lang="ts">
	// Settings › DNS: the accounts at DNS providers, the zones each token sees, a new check, another
	// name or token, and taking an account out.
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RadarIcon from '@lucide/svelte/icons/radar';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { routeAction } from '#lib/action-url.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { DNS_NAMES } from '#lib/dns-providers.js';
	import { formatDateTime } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { DnsAccountView } from '#lib/server/dns/types.js';
	import { toast } from '#lib/toast.js';
	import * as m from '#lib/paraglide/messages.js';
	import DnsAccountFields from './DnsAccountFields.svelte';

	let { accounts }: { accounts: readonly DnsAccountView[] } = $props();

	let adding = $state(false);
	let editing = $state<DnsAccountView | null>(null);
	let removing = $state<DnsAccountView | null>(null);

	const verbs = new RowActions();
	const check = (a: DnsAccountView) =>
		verbs.run(
			routeAction('/settings', 'dnsCheck'),
			{ id: a.id },
			(data) =>
				m.dns_checked({
					name: a.name,
					count: Array.isArray(data.zones) ? data.zones.length : 0
				}),
			{ key: a.id }
		);
	const saved = (data: Record<string, unknown>) => {
		toast.success(m.dns_saved({ name: String(data.name) }));
		editing = null;
	};
</script>

{#snippet nameCell(a: DnsAccountView)}
	<RowTitle name={a.name}>
		<StatusBadge tone="ok" text={m.dns_connected({ count: a.zones.length })} />
	</RowTitle>
	<Muted as="span">{DNS_NAMES[a.kind]}</Muted>
{/snippet}

{#snippet zonesCell(a: DnsAccountView)}
	<div class="flex min-w-0 flex-col gap-1.5" data-testid="dns-zones">
		<div class="flex flex-wrap gap-1.5">
			{#each a.zones as zone (zone)}
				<StatusBadge tone={a.elsewhere.includes(zone) ? 'warn' : 'info'} icon={false} text={zone} />
			{/each}
		</div>
		{#if a.elsewhere.length}
			<Muted>{m.dns_elsewhere({ zones: a.elsewhere.join(', ') })}</Muted>
		{/if}
	</div>
{/snippet}

<SectionCard title={m.dns_title()} description={m.dns_desc()} data-testid="dns-accounts">
	{#snippet tools()}
		<RefreshButton scope="settings" />
		<AddButton label={m.dns_add()} onclick={() => (adding = true)} />
	{/snippet}
	<RecordTable
		label={m.dns_title()}
		items={accounts}
		empty={{ icon: GlobeIcon, title: m.dns_empty_title(), description: m.dns_empty_desc() }}
		rowKey={(a: DnsAccountView) => a.id}
		row={(a: DnsAccountView) => ({ 'data-testid': 'dns-account', 'data-name': a.name })}
		columns={[
			{ label: m.dns_col_account(), main: true, cell: nameCell },
			{ label: m.dns_col_zones(), wrap: true, cell: zonesCell },
			{
				label: m.dns_col_checked(),
				hideBelow: 'sm',
				muted: true,
				text: (a: DnsAccountView) => formatDateTime(a.checkedAt)
			}
		]}
	>
		{#snippet actions(a: DnsAccountView)}
			<RowMenu label={m.sites_row_menu({ name: a.name })} disabled={verbs.busy(a.id)}>
				<RowMenuItem icon={RadarIcon} label={m.dns_check()} onselect={() => void check(a)} />
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => (editing = a)} />
				<RowMenuItem
					icon={Trash2Icon}
					label={m.dns_remove()}
					danger
					onselect={() => (removing = a)}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

<FormDialog
	bind:open={adding}
	title={m.dns_add_title()}
	description={m.dns_add_desc()}
	action={routeAction('/settings', 'dnsAdd')}
	submitLabel={m.dns_add_submit()}
	onsuccess={saved}
>
	{#snippet children(errors: Record<string, string>)}
		<DnsAccountFields account={null} {errors} />
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => editing !== null, (open) => !open && (editing = null)}
	title={m.dns_edit_title({ name: editing?.name ?? '' })}
	description={m.dns_edit_desc()}
	action={routeAction('/settings', 'dnsChange')}
	fields={{ id: editing?.id ?? '' }}
	submitLabel={m.action_save()}
	onsuccess={saved}
>
	{#snippet children(errors: Record<string, string>)}
		{#if editing}<DnsAccountFields account={editing} {errors} />{/if}
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => removing !== null, (open) => !open && (removing = null)}
	danger
	title={m.dns_remove_title({ name: removing?.name ?? '' })}
	description={m.dns_remove_desc({
		zones: removing?.zones.filter((z) => !removing?.elsewhere.includes(z)).join(', ') || '-'
	})}
	action={routeAction('/settings', 'dnsRemove')}
	fields={{ id: removing?.id ?? '' }}
	submitLabel={m.dns_remove_submit()}
	onsuccess={() => {
		toast.success(m.dns_removed({ name: removing?.name ?? '' }));
		removing = null;
	}}
/>
