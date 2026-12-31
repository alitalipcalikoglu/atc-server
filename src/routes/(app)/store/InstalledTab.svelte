<script lang="ts">
	import { jobIdOf } from '#lib/job-id.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	// Store › Installed: the stacks made from templates, their state, site and template updates.
	import ActivityIcon from '@lucide/svelte/icons/activity';
	import ArrowUpCircleIcon from '@lucide/svelte/icons/circle-arrow-up';
	import GlobeIcon from '@lucide/svelte/icons/globe';
	import LayersIcon from '@lucide/svelte/icons/layers';
	import PackageIcon from '@lucide/svelte/icons/package';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import DiffView from '#lib/components/app/DiffView.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import StackDataNotice from '#lib/components/app/StackDataNotice.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import AppFacts from '#lib/components/store/AppFacts.svelte';
	import DomainFields from '#lib/components/store/DomainFields.svelte';
	import StoreFields from '#lib/components/store/StoreFields.svelte';
	import StoreTile from '#lib/components/store/StoreTile.svelte';
	import ComposeReview from '#lib/components/store/ComposeReview.svelte';
	import { act } from '#lib/action-url.js';
	import { showDnsResult } from '#lib/site-warning.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { StoreInstallView } from '#lib/store.js';

	let {
		installs,
		backupRepos,
		dnsReady
	}: { installs: StoreInstallView[]; backupRepos: number; dnsReady: boolean } = $props();

	type Kind = 'update' | 'address' | 'recover' | 'remove' | 'facts';
	type Active = { kind: Kind; app: StoreInstallView } | null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	let jobId = $state<string | null>(null);
	let jobTitle = $state('');
	let backup = $state(true);
	let removeData = $state(false);
	const open = (kind: Kind, app: StoreInstallView): void => {
		backup = backupRepos > 0;
		removeData = false;
		active = { kind, app };
	};
	const follow = (title: string) => (data: Record<string, unknown>) => {
		jobTitle = title;
		jobId = jobIdOf(data);
	};

	const stateBadge = {
		running: { tone: 'ok', text: m.store_state_running },
		partial: { tone: 'warn', text: m.store_state_partial },
		starting: { tone: 'info', text: m.store_state_starting },
		unhealthy: { tone: 'err', text: m.store_state_unhealthy },
		stopped: { tone: 'muted', text: m.store_state_stopped },
		unknown: { tone: 'warn', text: m.store_state_unknown },
		busy: { tone: 'info', text: m.store_state_busy },
		unfinished: { tone: 'err', text: m.store_state_unfinished }
	} as const;
</script>

{#snippet appCell(a: StoreInstallView)}
	<div class="flex min-w-0 items-center gap-3">
		<StoreTile name={a.name} color={a.color} size={32} />
		<div class="flex min-w-0 flex-col">
			<span class="font-medium break-words">{a.name}</span>
			<span class="font-mono text-sm wrap-anywhere text-muted-foreground">{a.stack}</span>
			<!-- a column of its own left the name a few letters of room on a phone -->
			<div class="pt-1 sm:hidden">{@render versionCell(a)}</div>
		</div>
	</div>
{/snippet}

{#snippet versionCell(a: StoreInstallView)}
	<div class="flex min-w-0 flex-col items-start gap-1">
		<span>{a.version}</span>
		{#if a.update}
			<StatusBadge tone="info" text={m.store_update_available({ version: a.update })} />
		{:else if a.imageUpdate}
			<StatusBadge tone="info" text={m.store_image_update()} />
		{:else if a.pinned}
			<StatusBadge tone="warn" text={m.store_pinned()} />
		{:else if a.orphan}
			<StatusBadge tone="muted" text={m.store_orphan()} />
		{/if}
		<!-- here, not beside the site: that column is left out on a phone -->
		{#if a.addressOld}<StatusBadge tone="warn" text={m.store_address_old()} />{/if}
		{#if a.changed}<StatusBadge tone="warn" text={m.store_changed_outside()} />{/if}
	</div>
{/snippet}

{#snippet stateCell(a: StoreInstallView)}
	<StatusBadge tone={stateBadge[a.state].tone} text={stateBadge[a.state].text()} />
{/snippet}

{#snippet siteCell(a: StoreInstallView)}
	{#if a.site}
		<a class="wrap-anywhere underline-offset-4 hover:underline" href={href(`/sites/${a.site.id}`)}>
			{a.site.domain}
		</a>
	{:else}
		<Muted as="span">{m.store_no_site()}</Muted>
	{/if}
{/snippet}

<SectionCard title={m.store_installed_title()} description={m.store_installed_desc()}>
	{#snippet tools()}
		<RefreshButton scope="store" />
	{/snippet}
	<RecordTable
		label={m.store_installed_title()}
		testid="store-installs"
		items={installs}
		empty={{
			icon: PackageIcon,
			title: m.store_installed_empty_title(),
			description: m.store_installed_empty_desc()
		}}
		rowKey={(a: StoreInstallView) => a.stack}
		row={(a: StoreInstallView) => ({ 'data-testid': 'store-install-row', 'data-stack': a.stack })}
		columns={[
			{ label: m.store_col_app(), main: true, wrap: true, cell: appCell },
			{ label: m.store_col_version(), hideBelow: 'sm', cell: versionCell },
			{ label: m.store_col_state(), cell: stateCell },
			{ label: m.store_col_site(), hideBelow: 'md', cell: siteCell },
			{
				label: m.store_col_installed(),
				hideBelow: 'lg',
				text: (a: StoreInstallView) => formatDateTime(a.installedAt)
			}
		]}
	>
		{#snippet actions(a: StoreInstallView)}
			<RowMenu label={m.store_menu({ name: a.stack })}>
				<RowMenuItem
					icon={ActivityIcon}
					label={m.store_facts_open()}
					onselect={() => open('facts', a)}
				/>
				{#if a.unfinished}
					<RowMenuItem
						icon={Undo2Icon}
						label={m.store_recover()}
						onselect={() => open('recover', a)}
					/>
				{/if}
				{#if a.unfinished !== 'address' && (a.update || a.imageUpdate || a.pinned)}
					<RowMenuItem
						icon={ArrowUpCircleIcon}
						label={m.store_update()}
						onselect={() => open('update', a)}
					/>
				{/if}
				{#if a.web && a.unfinished !== 'update' && (!a.site || a.addressOld)}
					<RowMenuItem
						icon={GlobeIcon}
						label={a.site ? m.store_address_write() : m.store_address_add()}
						onselect={() => open('address', a)}
					/>
				{/if}
				<RowMenuItem
					icon={LayersIcon}
					label={m.store_open_stack()}
					href={href('/docker?tab=stacks')}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.store_remove()}
					danger
					onselect={() => open('remove', a)}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

<JobDialog
	bind:jobId
	title={jobTitle}
	onend={(_ok, result) => showDnsResult((result as { dns?: unknown } | null)?.dns)}
/>

{#if active?.kind === 'facts'}
	<AppFacts bind:open={dialogs.facts.open} stack={active.app.stack} />
{:else if active?.kind === 'update'}
	{@const a = active.app}
	<FormDialog
		bind:open={dialogs.update.open}
		title={a.update
			? m.store_update_title({ name: a.name, version: a.update })
			: m.store_update_images_title({ name: a.name })}
		description={a.update
			? m.store_update_desc({ stack: a.stack })
			: m.store_update_images_desc({ stack: a.stack })}
		action={act('update')}
		fields={{
			stack: a.stack,
			...(backupRepos > 0 ? {} : { backup: 'off' }),
			...(a.edited ? { overwrite: 'on' } : {})
		}}
		submitLabel={m.store_update_submit()}
		onsuccess={follow(m.store_update_job({ name: a.stack }))}
	>
		{#snippet children(errors: Record<string, string>)}
			<ComposeReview findings={a.review} />
			{#if a.edited}
				<Notice tone="warn" title={m.store_update_edited_title()} testid="store-update-edited">
					{m.store_update_edited_desc()}
				</Notice>
				<DiffView
					label={m.store_update_edited_diff()}
					before={a.edited.before}
					after={a.edited.after}
				/>
			{/if}
			{#if a.asks.length}
				<Notice tone="info" title={m.store_update_asks_title()} testid="store-update-asks">
					{m.store_update_asks_desc()}
				</Notice>
				<StoreFields fields={a.asks} {errors} />
			{/if}
			{#if backupRepos > 0}
				<SwitchField
					id="store-update-backup"
					name="backup"
					values={['on', 'off']}
					label={m.store_update_backup()}
					help={m.store_update_backup_help()}
					bind:checked={backup}
				/>
			{:else}
				<Notice tone="warn" title={m.store_update_no_backup_title()}>
					{m.store_update_no_backup_desc()}
				</Notice>
			{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'address'}
	{@const a = active.app}
	{@const written = follow(m.store_address_job({ name: a.stack }))}
	<FormDialog
		bind:open={dialogs.address.open}
		title={m.store_address_title({ name: a.name })}
		description={a.site
			? m.store_address_desc_site({ domain: a.site.domain })
			: m.store_address_desc()}
		action={act('address')}
		fields={{ stack: a.stack }}
		submitLabel={m.store_address_submit()}
		onsuccess={written}
	>
		{#snippet children(errors: Record<string, string>)}
			{#if !a.site}
				<DomainFields
					value={a.web?.offer}
					https
					httpsRequired={a.web?.httpsRequired}
					required
					{dnsReady}
					unclaimed={a.web?.unclaimed ?? null}
					error={errors.domain}
				/>
			{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'recover'}
	{@const a = active.app}
	<FormDialog
		bind:open={dialogs.recover.open}
		title={m.store_recover_title({ name: a.stack })}
		description={a.unfinished === 'address'
			? m.store_recover_desc_address()
			: m.store_recover_desc_update()}
		action={act('recover')}
		fields={{ stack: a.stack }}
		submitLabel={m.store_recover_submit()}
		onsuccess={follow(m.store_recover_job({ name: a.stack }))}
	/>
{:else if active?.kind === 'remove'}
	{@const a = active.app}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.store_remove_title({ name: a.stack })}
		description={a.site
			? m.store_remove_desc_site({ stack: a.stack, domain: a.site.domain })
			: m.store_remove_desc({ stack: a.stack })}
		action={act('remove')}
		fields={{ stack: a.stack }}
		submitLabel={m.store_remove_submit()}
		onsuccess={follow(m.store_remove_job({ name: a.stack }))}
	>
		<SwitchField
			id="store-remove-data"
			name="removeData"
			values={['on', 'off']}
			label={m.store_remove_data()}
			bind:checked={removeData}
		/>
		<StackDataNotice stack={a.stack} removed={removeData} />
		<Muted>{removeData ? m.store_remove_data_on() : m.store_remove_data_off()}</Muted>
	</FormDialog>
{/if}
