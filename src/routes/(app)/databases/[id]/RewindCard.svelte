<script lang="ts">
	import { act } from '#lib/action-url.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { type DatabaseSummary, REWIND_DAYS } from '#lib/databases.js';
	import { wallText } from '#lib/datetime.js';
	import { dateTimePrefs } from '#lib/datetime-prefs.svelte.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { mayChange } from '#lib/may-change.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		database,
		rewind
	}: {
		database: DatabaseSummary;
		rewind: {
			days: number | null;
			from: string | null;
			bytes: number | null;
			last: { at: string; status: 'running' | 'ok' | 'failed'; error: string | null } | null;
		};
	} = $props();

	type Active = null | { kind: 'enable' | 'change' | 'disable' | 'go' };
	let active = $state<Active>(null);
	let jobId = $state<string | null>(null);
	let jobTitle = $state<string>(m.rewind_job_set());
	let target = $state<string>('new');
	/** The moment the window to go back was opened: nothing later can be chosen. */
	let now = $state('');
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	const zone = $derived(dateTimePrefs().zone);
	/** The copy ended somewhere in this second: the first one to choose is the next. */
	const first = $derived(
		rewind.from ? wallText(new Date(Date.parse(rewind.from) + 999), zone) : undefined
	);
	const size = $derived(rewind.bytes === null ? '—' : formatBytes(rewind.bytes));
	const items = $derived(
		rewind.days === null
			? []
			: [
					{ label: m.rewind_row_days(), value: m.rewind_days({ count: rewind.days }) },
					{
						label: m.rewind_row_from(),
						value: rewind.from ? formatDateTime(rewind.from) : m.rewind_row_from_none()
					},
					...(rewind.last
						? [
								{
									label: m.rewind_row_last(),
									value:
										rewind.last.status === 'running'
											? m.rewind_last_running()
											: formatDateTime(rewind.last.at)
								}
							]
						: []),
					{ label: m.rewind_row_size(), value: size }
				]
	);
	const started = (title: string) => (id: string) => {
		jobTitle = title;
		jobId = id;
	};
	const open = (kind: NonNullable<Active>['kind']) => {
		if (kind === 'go') now = wallText(new Date(), zone);
		active = { kind };
	};
</script>

{#snippet daysField(errors: Record<string, string>)}
	<NumberField
		id="rewind-days"
		name="days"
		label={m.rewind_field_days()}
		help={m.rewind_field_days_help()}
		min={REWIND_DAYS.min}
		max={REWIND_DAYS.max}
		value={String(rewind.days ?? REWIND_DAYS.normal)}
		error={errors.days}
		required
	/>
{/snippet}

<SectionCard title={m.rewind_title()} description={m.rewind_desc()} layout="stack">
	{#snippet tools()}
		<StatusBadge
			tone={rewind.days === null ? 'muted' : 'ok'}
			text={rewind.days === null ? m.rewind_off() : m.rewind_on()}
		/>
		<RefreshButton scope="database" />
	{/snippet}

	{#if rewind.last?.status === 'failed'}
		<Notice tone="warn" testid="rewind-failed">
			{m.rewind_last_failed({ error: rewind.last.error ?? '' })}
		</Notice>
	{/if}
	{#if items.length}<KeyValue {items} />{/if}
	<Muted>{m.rewind_same_disk()}</Muted>
	{#if mayChange()}
		<div class="flex flex-wrap gap-2">
			{#if rewind.days === null}
				<Button variant="secondary" class="tap" onclick={() => open('enable')}>
					{m.rewind_enable()}
				</Button>
			{:else}
				<Button
					variant="secondary"
					class="tap"
					disabled={rewind.from === null}
					onclick={() => open('go')}
				>
					{m.rewind_go()}
				</Button>
				<Button variant="secondary" class="tap" onclick={() => open('change')}>
					{m.rewind_change()}
				</Button>
				<Button variant="destructive" class="tap" onclick={() => open('disable')}>
					{m.rewind_disable()}
				</Button>
			{/if}
		</div>
	{/if}
</SectionCard>

{#if active?.kind === 'enable'}
	<FormDialog
		bind:open={dialogs.enable.open}
		title={m.rewind_enable_title()}
		description={m.rewind_enable_desc({ name: database.name })}
		action={act('rewindSet')}
		fields={{ id: database.id }}
		submitLabel={m.rewind_enable_submit()}
		onjob={started(m.rewind_job_set())}
		children={daysField}
	/>
{:else if active?.kind === 'change'}
	<FormDialog
		bind:open={dialogs.change.open}
		title={m.rewind_change_title()}
		description={m.rewind_change_desc()}
		action={act('rewindSet')}
		fields={{ id: database.id }}
		submitLabel={m.rewind_change_submit()}
		onjob={started(m.rewind_job_set())}
		children={daysField}
	/>
{:else if active?.kind === 'disable'}
	<FormDialog
		bind:open={dialogs.disable.open}
		danger
		title={m.rewind_disable_title()}
		description={m.rewind_disable_desc({ size, name: database.name })}
		action={act('rewindSet')}
		fields={{ id: database.id, days: 'off' }}
		submitLabel={m.rewind_disable_submit()}
		onjob={started(m.rewind_job_set())}
	/>
{:else if active?.kind === 'go'}
	<FormDialog
		bind:open={dialogs.go.open}
		title={m.rewind_go_title({ name: database.name })}
		description={m.rewind_go_desc({ from: rewind.from ? formatDateTime(rewind.from) : '' })}
		action={act('rewind')}
		fields={{ id: database.id }}
		submitLabel={m.rewind_go_submit()}
		onjob={started(m.rewind_job_go())}
	>
		{#snippet children(errors: Record<string, string>)}
			<TextField
				id="rewind-at"
				name="at"
				type="datetime-local"
				step={1}
				min={first}
				max={now}
				value={now}
				label={m.rewind_field_at({ zone })}
				error={errors.at}
				required
			/>
			<SelectField
				id="rewind-target"
				name="target"
				label={m.rewind_field_target()}
				options={[
					{ value: 'new', label: m.rewind_target_new() },
					{ value: 'place', label: m.rewind_target_place() }
				]}
				bind:value={target}
				help={target === 'new' ? m.rewind_target_new_help() : m.rewind_target_place_help()}
			/>
			{#if target === 'new'}
				<TextField
					id="rewind-name"
					name="name"
					label={m.db_field_name()}
					value={m.rewind_new_name({ name: database.name })}
					maxlength={80}
					required
					error={errors.name}
				/>
			{/if}
		{/snippet}
	</FormDialog>
{/if}

<JobDialog bind:jobId title={jobTitle} />
