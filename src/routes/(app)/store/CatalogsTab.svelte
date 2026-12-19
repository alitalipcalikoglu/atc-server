<script lang="ts">
	// Store › Catalogs: template lists fetched over HTTPS, optionally pinned to their SHA-256.
	import BookOpenIcon from '@lucide/svelte/icons/book-open';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { StoreCatalogView } from '#lib/store.js';

	let { catalogs }: { catalogs: StoreCatalogView[] } = $props();

	type Active = { kind: 'add' } | { kind: 'refresh' | 'remove'; catalog: StoreCatalogView } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const FORMAT = `{
  "name": "Team templates",
  "templates": [ { "id": "…", "name": "…", "compose": "services: …", … } ]
}`;
</script>

{#snippet nameCell(c: StoreCatalogView)}
	<div class="flex min-w-0 flex-col">
		<span class="font-medium break-words">{c.name}</span>
		<span class="font-mono text-sm break-all text-muted-foreground">{c.url}</span>
	</div>
{/snippet}

{#snippet stateCell(c: StoreCatalogView)}
	<div class="flex min-w-0 flex-col items-start gap-1">
		{#if c.error}
			<StatusBadge tone="err" text={m.store_catalog_failed()} />
			<Muted as="span">{c.error}</Muted>
		{:else}
			<StatusBadge tone="ok" text={m.store_catalog_templates({ count: c.templates })} />
		{/if}
		{#if c.sha256}<StatusBadge tone="info" icon={false} text={m.store_catalog_pinned()} />{/if}
	</div>
{/snippet}

<SectionCard title={m.store_catalogs_title()} description={m.store_catalogs_desc()} layout="stack">
	{#snippet tools()}
		<AddButton
			label={m.store_catalog_add()}
			testid="store-catalog-add"
			onclick={() => (active = { kind: 'add' })}
		/>
	{/snippet}
	<RecordTable
		label={m.store_catalogs_title()}
		testid="store-catalogs"
		items={catalogs}
		empty={{
			icon: BookOpenIcon,
			title: m.store_catalogs_empty_title(),
			description: m.store_catalogs_empty_desc()
		}}
		rowKey={(c: StoreCatalogView) => c.id}
		row={(c: StoreCatalogView) => ({ 'data-testid': 'store-catalog-row', 'data-name': c.name })}
		columns={[
			{ label: m.store_col_catalog(), main: true, wrap: true, cell: nameCell },
			{ label: m.store_col_state(), cell: stateCell },
			{
				label: m.store_col_fetched(),
				hideBelow: 'md',
				text: (c: StoreCatalogView) => (c.fetchedAt ? formatDateTime(c.fetchedAt) : '')
			}
		]}
	>
		{#snippet actions(c: StoreCatalogView)}
			<RowMenu label={m.store_menu({ name: c.name })}>
				<RowMenuItem
					icon={RefreshCwIcon}
					label={m.store_catalog_refresh()}
					onselect={() => (active = { kind: 'refresh', catalog: c })}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.store_catalog_remove()}
					danger
					onselect={() => (active = { kind: 'remove', catalog: c })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
	<Muted>{m.store_catalog_format()}</Muted>
	<CommandBlock command={FORMAT} label={m.store_catalog_format_copy()} />
</SectionCard>

{#if active?.kind === 'add'}
	<FormDialog
		bind:open={dialogs.add.open}
		title={m.store_catalog_add_title()}
		description={m.store_catalog_add_desc()}
		action={act('catalogAdd')}
		submitLabel={m.store_catalog_add_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(m.store_catalog_added({ name: String(data.name) }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="store-catalog-url"
				name="url"
				label={m.store_catalog_url()}
				help={m.store_catalog_url_help()}
				placeholder={m.store_catalog_url_placeholder()}
				maxlength={500}
				error={errors.url}
				required
				autofocus
			/>
			<TextField
				id="store-catalog-sha"
				name="sha256"
				label={m.store_catalog_sha()}
				help={m.store_catalog_sha_help()}
				maxlength={64}
				error={errors.sha256}
			/>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'refresh'}
	{@const c = active.catalog}
	<FormDialog
		bind:open={dialogs.refresh.open}
		title={m.store_catalog_refresh_title({ name: c.name })}
		description={m.store_catalog_refresh_desc()}
		action={act('catalogRefresh')}
		fields={{ id: c.id }}
		submitLabel={m.store_catalog_refresh_submit()}
		onsuccess={(data: Record<string, unknown>) =>
			toast.success(
				m.store_catalog_refreshed({ name: c.name, count: Number(data.templates ?? 0) })
			)}
	/>
{:else if active?.kind === 'remove'}
	{@const c = active.catalog}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.store_catalog_remove_title({ name: c.name })}
		description={m.store_catalog_remove_desc({ name: c.name })}
		action={act('catalogRemove')}
		fields={{ id: c.id }}
		submitLabel={m.store_catalog_remove_submit()}
		onsuccess={() => toast.success(m.store_catalog_removed({ name: c.name }))}
	/>
{/if}
