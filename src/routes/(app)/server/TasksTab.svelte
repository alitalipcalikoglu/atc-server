<script lang="ts">
	// Server › Scheduled tasks: commands the server runs on a schedule (systemd timers written by the
	// agent), their last run and history, and the hand-written crontab lines found on the server.
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ClockIcon from '@lucide/svelte/icons/clock';
	import ScrollTextIcon from '@lucide/svelte/icons/scroll-text';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import StepForwardIcon from '@lucide/svelte/icons/step-forward';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import type { TaskRunView, TaskView, CrontabLine, TaskAppChoice } from '#lib/tasks.js';
	import { cronText, scheduleText } from '#lib/cron-text.js';
	import { taskResultLabel } from '#lib/tasks-labels.js';
	import { dialogsOf } from '#lib/dialogs.js';
	import TaskFormDialog from './TaskFormDialog.svelte';
	import TaskHistoryDialog from './TaskHistoryDialog.svelte';
	import CrontabCard from './CrontabCard.svelte';

	let {
		tasks,
		apps,
		users,
		homes,
		crontab,
		defaultRuns
	}: {
		tasks: readonly TaskView[];
		apps: readonly TaskAppChoice[];
		users: readonly string[];
		/** Home folder of each user. */
		homes: Readonly<Record<string, string>>;
		defaultRuns: readonly string[];
		crontab: readonly CrontabLine[];
	} = $props();

	type Active =
		| { kind: 'form'; task: TaskView | null }
		| { kind: 'run' | 'delete' | 'stop'; task: TaskView }
		| { kind: 'history'; task: TaskView; runs: TaskRunView[] }
		| null;
	let active = $state<Active>(null);
	const dialogs = dialogsOf(
		() => active,
		() => (active = null)
	);

	/** The window opens once the runs are here, so it has its final size from the start. */
	async function history(t: TaskView): Promise<void> {
		const got = await getJson<Replies['tasks/runs']>(
			`/api/tasks/${encodeURIComponent(t.id)}/runs`
		).catch(() => null);
		if (!got) return void toast.error(m.tool_window_failed());
		active = { kind: 'history', task: t, runs: got.runs };
	}

	const verbs = new RowActions();
	const toggle = (t: TaskView) =>
		verbs.run('taskToggle', { id: t.id, enabled: t.enabled ? '0' : '1' }, () =>
			t.enabled ? m.tasks_paused({ name: t.name }) : m.tasks_resumed({ name: t.name })
		);
</script>

{#snippet nameCell(t: TaskView)}
	<RowTitle name={t.name}>
		{#if !t.enabled}
			<StatusBadge tone="muted" text={m.tasks_state_off()} />
		{/if}
		{#if t.running}
			<StatusBadge tone="info" text={m.tasks_state_running()} />
		{/if}
		{#if t.appName}
			<StatusBadge tone="info" icon={false} text={t.appName} />
		{/if}
		{#if t.problem}
			<StatusBadge tone="warn" text={m.tasks_state_not_written()} />
		{/if}
	</RowTitle>
	<div class="min-w-0 truncate font-mono text-sm text-muted-foreground">
		{t.command.split('\n')[0]}
	</div>
	{#if t.problem}
		<Muted as="div" data-testid="task-problem">
			{m.tasks_not_written_reason({ error: t.problem })}
		</Muted>
	{/if}
{/snippet}
{#snippet scheduleCell(t: TaskView)}
	{@const text = cronText(t.schedule)}
	<div class={text ? 'text-sm' : 'font-mono text-sm'} title={t.schedule}>
		{scheduleText(t.schedule)}
	</div>
	<Muted as="div">
		{t.nextRuns[0] ? m.tasks_next({ time: formatDateTime(t.nextRuns[0]) }) : m.docker_value_none()}
	</Muted>
{/snippet}
{#snippet lastCell(t: TaskView)}
	<span data-testid="task-last">
		{#if t.last}
			<StatusBadge tone={t.last.ok ? 'ok' : 'err'} text={taskResultLabel(t.last)} />
			<Muted as="div">{t.last.at ? formatDateTime(t.last.at) : ''}</Muted>
		{:else}
			<Muted as="span">{m.tasks_never()}</Muted>
		{/if}
	</span>
{/snippet}

<SectionCard title={m.tasks_title()} description={m.tasks_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="server" />
		<AddButton
			label={m.tasks_new()}
			onclick={() => (active = { kind: 'form', task: null })}
			testid="task-new"
		/>
	{/snippet}
	<RecordTable
		label={m.tasks_title()}
		items={tasks}
		empty={{ icon: ClockIcon, title: m.tasks_empty_title(), description: m.tasks_empty_desc() }}
		rowKey={(t: TaskView) => t.id}
		row={(t: TaskView) => ({ 'data-testid': 'task-row', 'data-id': t.id })}
		columns={[
			{ label: m.tasks_col_task(), main: true, wrap: true, cell: nameCell },
			{ label: m.tasks_col_schedule(), hideBelow: 'md', cell: scheduleCell },
			{ label: m.tasks_col_user(), hideBelow: 'lg', mono: true, text: (t: TaskView) => t.user },
			{ label: m.tasks_col_last(), cell: lastCell }
		]}
	>
		{#snippet actions(t: TaskView)}
			<RowIconButton
				icon={PlayIcon}
				label={m.tasks_run({ name: t.name })}
				onclick={() => (active = { kind: 'run', task: t })}
			/>
			<RowMenu label={m.tasks_row_menu({ name: t.name })}>
				<RowMenuItem
					icon={ScrollTextIcon}
					label={m.tasks_history()}
					onselect={() => void history(t)}
				/>
				{#if t.running}
					<RowMenuItem
						icon={SquareIcon}
						label={m.tasks_stop()}
						danger
						onselect={() => (active = { kind: 'stop', task: t })}
					/>
				{/if}
				<RowMenuItem
					icon={PencilIcon}
					label={m.action_edit()}
					onselect={() => (active = { kind: 'form', task: t })}
				/>
				<RowMenuItem
					icon={t.enabled ? PauseIcon : StepForwardIcon}
					label={t.enabled ? m.tasks_pause() : m.tasks_resume()}
					onselect={() => void toggle(t)}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.tasks_delete()}
					danger
					onselect={() => (active = { kind: 'delete', task: t })}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

<CrontabCard {crontab} />

{#if active?.kind === 'form'}
	<TaskFormDialog
		bind:open={dialogs.form.open}
		task={active.task}
		{apps}
		{users}
		{homes}
		{defaultRuns}
	/>
{:else if active?.kind === 'history'}
	<TaskHistoryDialog bind:open={dialogs.history.open} task={active.task} runs={active.runs} />
{:else if active?.kind === 'run'}
	{@const t = active.task}
	<FormDialog
		bind:open={dialogs.run.open}
		title={m.tasks_run_title({ name: t.name })}
		description={m.tasks_run_desc({ user: t.user, cwd: t.cwd })}
		action={act('taskRun')}
		fields={{ id: t.id }}
		submitLabel={m.tasks_run_submit()}
		onsuccess={(data) => {
			const name = t.name;
			const finished = (data as { finished?: boolean | null } | undefined)?.finished;
			if (finished === true) toast.success(m.tasks_run_ok({ name }));
			else if (finished === false) toast.error(m.tasks_run_failed({ name }));
			else toast.info(m.tasks_run_started({ name }));
		}}
	>
		<CommandBlock command={t.command} label={m.tasks_command()} />
	</FormDialog>
{:else if active?.kind === 'delete'}
	{@const t = active.task}
	<FormDialog
		bind:open={dialogs.delete.open}
		title={m.tasks_delete_title({ name: t.name })}
		description={t.running
			? `${m.tasks_delete_desc({ name: t.name })} ${m.tasks_delete_running()}`
			: m.tasks_delete_desc({ name: t.name })}
		action={act('taskDelete')}
		fields={{ id: t.id }}
		submitLabel={m.tasks_delete_submit()}
		danger
		onsuccess={() => toast.success(m.tasks_deleted({ name: t.name }))}
	/>
{:else if active?.kind === 'stop'}
	{@const t = active.task}
	<FormDialog
		bind:open={dialogs.stop.open}
		title={m.tasks_stop_title({ name: t.name })}
		description={m.tasks_stop_desc()}
		action={act('taskStop')}
		fields={{ id: t.id }}
		submitLabel={m.tasks_stop_submit()}
		danger
		onsuccess={() => toast.success(m.tasks_stopped({ name: t.name }))}
	/>
{/if}
