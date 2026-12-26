<script lang="ts">
	// The hand-written crontab lines of the server; a line can become a task.
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
	import ClockIcon from '@lucide/svelte/icons/clock';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import type { CrontabLine } from '#lib/tasks.js';

	let {
		crontab
	}: {
		crontab: readonly CrontabLine[];
	} = $props();

	let moving = $state<CrontabLine | null>(null);
</script>

<SectionCard title={m.tasks_crontab_title()} description={m.tasks_crontab_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="server" />
	{/snippet}
	<RecordTable
		label={m.tasks_crontab_title()}
		items={crontab}
		empty={{
			icon: ClockIcon,
			title: m.tasks_crontab_empty_title(),
			description: m.tasks_crontab_empty_desc()
		}}
		rowKey={(c: CrontabLine) => `${c.file}:${c.line}`}
		row={() => ({ 'data-testid': 'crontab-row' })}
		columns={[
			{
				label: m.tasks_col_command(),
				main: true,
				wrap: true,
				mono: true,
				text: (c: CrontabLine) => c.command
			},
			{ label: m.tasks_col_schedule(), mono: true, text: (c: CrontabLine) => c.schedule },
			{ label: m.tasks_col_user(), hideBelow: 'md', mono: true, text: (c: CrontabLine) => c.user },
			{
				label: m.tasks_col_file(),
				hideBelow: 'lg',
				mono: true,
				text: (c: CrontabLine) => `${c.file}:${c.line}`
			}
		]}
	>
		{#snippet actions(c: CrontabLine)}
			<RowIconButton
				icon={ArrowRightIcon}
				label={m.tasks_crontab_move({ command: c.command })}
				onclick={() => (moving = c)}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>

{#if moving}
	<FormDialog
		bind:open={() => true, (o) => !o && (moving = null)}
		title={m.tasks_crontab_move_title()}
		description={m.tasks_crontab_move_desc({ file: moving.file, line: moving.line })}
		action={act('taskImport')}
		fields={{ file: moving.file, line: String(moving.line), text: moving.text }}
		submitLabel={m.tasks_crontab_move_submit()}
		onsuccess={() => toast.success(m.tasks_crontab_moved())}
	>
		<CommandBlock command={moving.text} label={m.tasks_crontab_line()} />
		{#if Object.keys(moving.env).length > 0}
			<CommandBlock
				command={Object.entries(moving.env)
					.map(([k, v]) => `${k}=${v}`)
					.join('\n')}
				label={m.tasks_crontab_env()}
			/>
		{/if}
	</FormDialog>
{/if}
