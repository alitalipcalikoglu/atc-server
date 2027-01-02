<script lang="ts">
	// The copies kept here of databases of other servers, and what can be done with one.
	import CopyIcon from '@lucide/svelte/icons/copy';
	import LogInIcon from '@lucide/svelte/icons/log-in';
	import RefreshCcwIcon from '@lucide/svelte/icons/refresh-ccw';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import ShieldOffIcon from '@lucide/svelte/icons/shield-off';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { act } from '#lib/action-url.js';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import ForgetField from '#lib/components/app/ForgetField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { type StandbyView, standbyTone } from '#lib/databases.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import StandbyAdd from './StandbyAdd.svelte';

	let {
		standbys,
		servers,
		ready
	}: {
		standbys: readonly StandbyView[];
		servers: { value: string; label: string }[];
		ready: boolean;
	} = $props();

	type Active =
		| null
		| { kind: 'add' }
		| { kind: 'copy' | 'take' | 'auto' | 'manual' | 'remove'; of: StandbyView };
	let active = $state<Active>(null);
	let jobId = $state<string | null>(null);
	let witness = $state('');
	let down = $state(false);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);
	const onjob = (id: string): void => void (jobId = id);
	const open = (kind: 'copy' | 'take' | 'auto' | 'manual' | 'remove', of: StandbyView): void => {
		witness = '';
		down = false;
		active = { kind, of };
	};

	const labels: Record<StandbyView['state'], () => string> = {
		copying: m.standby_state_copying,
		following: m.standby_state_following,
		broken: m.standby_state_broken,
		taking: m.standby_state_taking,
		telling: m.standby_state_telling
	};
	/** Any but the server the database runs on. */
	const thirds = $derived(
		servers.filter((s) => !(active && 'of' in active && s.label === active.of.server))
	);
</script>

{#snippet nameCell(s: StandbyView)}
	<RowTitle name={s.name}>
		<StatusBadge tone={standbyTone(s)} text={labels[s.state]()} />
		{#if s.guarded}<StatusBadge tone="info" text={m.standby_auto()} />{/if}
	</RowTitle>
	<Muted as="div">
		<span class="wrap-anywhere">
			{m.standby_of({ server: s.server })}
			{#if s.state === 'telling'}· {m.standby_telling_desc()}{/if}
			{#if s.error}· {s.error}{/if}
		</span>
	</Muted>
{/snippet}
{#snippet syncedCell(s: StandbyView)}
	{s.syncedAt ? formatDateTime(s.syncedAt) : m.docker_value_none()}
{/snippet}

<SectionCard title={m.standby_title()} description={m.standby_desc()}>
	{#snippet tools()}
		<RefreshButton scope="databases" />
		<AddButton
			label={m.standby_add()}
			disabled={!ready || servers.length === 0}
			onclick={() => (active = { kind: 'add' })}
		/>
	{/snippet}
	<RecordTable
		label={m.standby_title()}
		testid="standbys-table"
		items={standbys}
		empty={{ icon: CopyIcon, title: m.standby_empty(), description: m.standby_empty_desc() }}
		rowKey={(s: StandbyView) => s.id}
		row={(s: StandbyView) => ({ 'data-testid': 'standby-row', 'data-state': s.state })}
		columns={[
			{ label: m.db_col_database(), main: true, wrap: true, cell: nameCell },
			{ label: m.standby_col_synced(), hideBelow: 'md', cell: syncedCell }
		]}
	>
		{#snippet actions(s: StandbyView)}
			<RowMenu label={m.sites_row_menu({ name: s.name })}>
				{#if s.state === 'following' || s.state === 'taking'}
					<RowMenuItem icon={LogInIcon} label={m.standby_take()} onselect={() => open('take', s)} />
				{/if}
				{#if s.guarded}
					<RowMenuItem
						icon={ShieldOffIcon}
						label={m.standby_auto_off()}
						onselect={() => open('manual', s)}
					/>
				{:else if s.state === 'following'}
					<RowMenuItem
						icon={ShieldCheckIcon}
						label={m.standby_auto_on()}
						onselect={() => open('auto', s)}
					/>
				{/if}
				{#if s.state === 'following' || s.state === 'broken'}
					<RowMenuItem
						icon={RefreshCcwIcon}
						label={m.standby_copy()}
						onselect={() => open('copy', s)}
					/>
				{/if}
				<RowMenuItem
					icon={Trash2Icon}
					label={m.standby_remove()}
					danger
					onselect={() => open('remove', s)}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if active?.kind === 'add'}
	<StandbyAdd bind:open={dialogs.add.open} {servers} {onjob} />
{:else if active?.kind === 'copy'}
	<FormDialog
		bind:open={dialogs.copy.open}
		danger
		title={m.standby_copy_title({ name: active.of.name })}
		description={m.standby_copy_desc()}
		action={act('standbyCopy')}
		fields={{ id: active.of.id }}
		submitLabel={m.standby_copy_submit()}
		{onjob}
	/>
{:else if active?.kind === 'take'}
	{@const s = active.of}
	<FormDialog
		bind:open={dialogs.take.open}
		title={m.standby_take_title({ name: s.name })}
		description={m.standby_take_desc({ server: s.server })}
		action={act('standbyTake')}
		fields={{ id: s.id }}
		submitLabel={m.standby_take_submit()}
		{onjob}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="standby-name"
				name="name"
				label={m.db_field_name()}
				value={s.name}
				maxlength={80}
				required
				error={errors.name}
			/>
			<CheckboxField
				id="standby-down"
				name="down"
				bind:checked={down}
				label={m.standby_take_down({ server: s.server })}
				help={m.standby_take_down_help()}
			/>
			{#if down}<Notice tone="warn">{m.standby_take_down_warn({ server: s.server })}</Notice>{/if}
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'auto'}
	{@const s = active.of}
	<FormDialog
		bind:open={dialogs.auto.open}
		title={m.standby_auto_title({ name: s.name })}
		description={m.standby_auto_desc({ server: s.server })}
		action={act('standbyAuto')}
		fields={{ id: s.id }}
		submitLabel={m.standby_auto_submit()}
		disabled={witness === ''}
		{onjob}
	>
		{#snippet children(errors: Record<string, string>)}
			{#if thirds.length}
				<SelectField
					id="standby-witness"
					name="witness"
					placeholder={m.standby_choose()}
					label={m.standby_witness()}
					help={m.standby_witness_help()}
					options={thirds}
					bind:value={witness}
					error={errors.witness}
				/>
			{:else}
				<Notice tone="info" testid="standby-no-third">
					{m.standby_no_third({ server: s.server })}
				</Notice>
			{/if}
			<Notice tone="warn">{m.standby_auto_warn({ server: s.server })}</Notice>
		{/snippet}
	</FormDialog>
{:else if active?.kind === 'manual'}
	{@const s = active.of}
	<FormDialog
		bind:open={dialogs.manual.open}
		danger
		title={m.standby_manual_title({ name: s.name })}
		description={m.standby_manual_desc({ server: s.server })}
		action={act('standbyAuto')}
		fields={{ id: s.id }}
		submitLabel={m.standby_manual_submit()}
		onsuccess={() => toast.success(m.standby_manual_done({ name: s.name }))}
	/>
{:else if active?.kind === 'remove'}
	{@const s = active.of}
	<FormDialog
		bind:open={dialogs.remove.open}
		danger
		title={m.standby_remove_title({ name: s.name })}
		description={s.state === 'telling'
			? m.standby_remove_desc_taken({ server: s.server })
			: m.standby_remove_desc({ server: s.server })}
		action={act('standbyRemove')}
		fields={{ id: s.id }}
		submitLabel={m.standby_remove_submit()}
		onsuccess={() => toast.success(m.standby_remove_done({ name: s.name }))}
	>
		{#if s.guarded}
			<ForgetField
				id="standby-forget"
				label={m.standby_remove_forget()}
				help={m.standby_remove_forget_help({ server: s.server })}
			/>
		{/if}
	</FormDialog>
{/if}

<JobDialog bind:jobId title={m.jobkind_db_standby()} />
