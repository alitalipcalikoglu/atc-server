<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import { track } from '#lib/loading.svelte.js';
	// Server › Scheduled tasks: commands the server runs on a schedule (systemd timers written by
	// the agent), their last run and history, and the hand-written crontab lines found on the server.
	import { toast } from '#lib/toast.js';
	import ArrowRightIcon from '@lucide/svelte/icons/arrow-right';
	import ClockIcon from '@lucide/svelte/icons/clock';
	import HistoryIcon from '@lucide/svelte/icons/history';
	import PauseIcon from '@lucide/svelte/icons/pause';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import PlayIcon from '@lucide/svelte/icons/play';
	import SquareIcon from '@lucide/svelte/icons/square';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import RowMenu from '#lib/components/app/RowMenu.svelte';
	import RowMenuItem from '#lib/components/app/RowMenuItem.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import ScheduleField from '#lib/components/app/ScheduleField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDateTime, runLength } from '#lib/format.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import {
		TASK_NOTIFY,
		TASK_PRESETS,
		TASK_USER,
		taskHome,
		taskPresetFor,
		type TaskRunView,
		type TaskView
	} from '#lib/tasks.js';
	import { notifyLabels, presetLabels } from '#lib/tasks-labels.js';
	import { cronText, scheduleText } from '#lib/cron-text.js';
	import * as m from '#lib/paraglide/messages.js';

	type AppChoice = { id: string; name: string; user: string; dir: string };
	type CronLine = {
		file: string;
		line: number;
		text: string;
		user: string;
		schedule: string;
		command: string;
		env: Record<string, string>;
	};

	let {
		tasks,
		apps,
		users,
		homes,
		crontab,
		defaultRuns
	}: {
		tasks: readonly TaskView[];
		apps: readonly AppChoice[];
		users: readonly string[];
		/** Home folder of each user. */
		homes: Readonly<Record<string, string>>;
		crontab: readonly CronLine[];
		defaultRuns: readonly string[];
	} = $props();

	// the form: a new task, or the one being changed
	let editing = $state<TaskView | 'new' | null>(null);
	let form = $state({ appId: '', user: '', cwd: '', persistent: false });
	function open(t: TaskView | 'new'): void {
		const first = users.includes(TASK_USER)
			? TASK_USER
			: (users.find((u) => u !== 'root') ?? users[0] ?? 'root');
		form =
			t === 'new'
				? {
						appId: '',
						user: first,
						cwd: taskHome(first, homes),
						persistent: false
					}
				: { appId: t.appId, user: t.user, cwd: t.cwd, persistent: t.persistent };
		editing = t;
	}
	const current = $derived(editing === 'new' ? null : editing);
	const app = $derived(apps.find((a) => a.id === form.appId));
	const appOptions = $derived([
		{ value: '', label: m.tasks_app_none() },
		...apps.map((a) => ({ value: a.id, label: a.name }))
	]);
	const userOptions = $derived(
		users.map((u) => ({
			value: u,
			label:
				u === 'root' ? m.tasks_user_root() : u === TASK_USER ? m.tasks_user_task({ user: u }) : u
		}))
	);
	const presetOptions = $derived(
		[...Object.keys(TASK_PRESETS), 'custom'].map((p) => ({
			value: p,
			label: presetLabels[p as keyof typeof presetLabels]()
		}))
	);
	const notifyOptions = TASK_NOTIFY.map((n) => ({ value: n, label: notifyLabels[n]() }));

	let deleting = $state<TaskView | null>(null);
	let stopping = $state<TaskView | null>(null);
	let moving = $state<CronLine | null>(null);

	// history window
	let viewing = $state<TaskView | null>(null);
	let runs = $state<TaskRunView[]>([]);
	/** The window opens once the runs are here, so it has its final size from the start. */
	async function history(t: TaskView): Promise<void> {
		const res = await track(fetch(`/api/tasks/${encodeURIComponent(t.id)}/runs`)).catch(() => null);
		const got = res?.ok
			? ((await res.json().catch(() => null)) as { runs: TaskRunView[] } | null)
			: null;
		if (!got) return void toast.error(m.tool_window_failed());
		runs = got.runs;
		viewing = t;
	}

	const verbs = new RowActions();
	let running = $state<TaskView | null>(null);
	const toggle = (t: TaskView) =>
		verbs.run('taskToggle', { id: t.id, enabled: t.enabled ? '0' : '1' }, () =>
			t.enabled ? m.tasks_paused({ name: t.name }) : m.tasks_resumed({ name: t.name })
		);

	const resultText = (r: { ok: boolean; code: number | null; result: string }): string =>
		r.ok
			? m.tasks_result_ok()
			: r.result === 'unrecorded'
				? m.tasks_result_unrecorded()
				: r.result === 'timeout'
					? m.tasks_result_timeout()
					: r.result === 'signal'
						? m.tasks_result_cut()
						: r.code !== null
							? m.tasks_result_code({ code: r.code })
							: m.tasks_result_failed();
	const took = (r: { startedAt: string | null; finishedAt: string | null }): string =>
		runLength(
			r.startedAt && r.finishedAt
				? Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 1000)
				: null
		);
	const lines = (text: string) =>
		text
			.split('\n')
			.filter((l, i, all) => l || i < all.length - 1)
			.map((text, id) => ({ id, text }));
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
			<StatusBadge tone={t.last.ok ? 'ok' : 'err'} text={resultText(t.last)} />
			<Muted as="div">{t.last.at ? formatDateTime(t.last.at) : ''}</Muted>
		{:else}
			<Muted as="span">{m.tasks_never()}</Muted>
		{/if}
	</span>
{/snippet}

<SectionCard title={m.tasks_title()} description={m.tasks_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="server" />
		<AddButton label={m.tasks_new()} onclick={() => open('new')} testid="task-new" />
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
				onclick={() => (running = t)}
			/>
			<RowMenu label={m.tasks_row_menu({ name: t.name })}>
				<RowMenuItem
					icon={HistoryIcon}
					label={m.tasks_history()}
					onselect={() => void history(t)}
				/>
				{#if t.running}
					<RowMenuItem
						icon={SquareIcon}
						label={m.tasks_stop()}
						danger
						onselect={() => (stopping = t)}
					/>
				{/if}
				<RowMenuItem icon={PencilIcon} label={m.action_edit()} onselect={() => open(t)} />
				<RowMenuItem
					icon={t.enabled ? PauseIcon : PlayIcon}
					label={t.enabled ? m.tasks_pause() : m.tasks_resume()}
					onselect={() => void toggle(t)}
				/>
				<RowMenuItem
					icon={Trash2Icon}
					label={m.tasks_delete()}
					danger
					onselect={() => (deleting = t)}
				/>
			</RowMenu>
		{/snippet}
	</RecordTable>
</SectionCard>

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
		rowKey={(c: CronLine) => `${c.file}:${c.line}`}
		row={() => ({ 'data-testid': 'crontab-row' })}
		columns={[
			{
				label: m.tasks_col_command(),
				main: true,
				wrap: true,
				mono: true,
				text: (c: CronLine) => c.command
			},
			{ label: m.tasks_col_schedule(), mono: true, text: (c: CronLine) => c.schedule },
			{ label: m.tasks_col_user(), hideBelow: 'md', mono: true, text: (c: CronLine) => c.user },
			{
				label: m.tasks_col_file(),
				hideBelow: 'lg',
				mono: true,
				text: (c: CronLine) => `${c.file}:${c.line}`
			}
		]}
	>
		{#snippet actions(c: CronLine)}
			<RowIconButton
				icon={ArrowRightIcon}
				label={m.tasks_crontab_move({ command: c.command })}
				onclick={() => (moving = c)}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>

<FormDialog
	bind:open={() => editing !== null, (o) => !o && (editing = null)}
	title={current ? m.tasks_edit_title({ name: current.name }) : m.tasks_new_title()}
	description={m.tasks_form_desc()}
	action={act('taskSave')}
	fields={{ id: current?.id ?? '' }}
	submitLabel={current ? m.action_save() : m.tasks_create()}
	onsuccess={() => {
		toast.success(current ? m.tasks_saved({ name: current.name }) : m.tasks_created());
		editing = null;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="task-name"
			name="name"
			label={m.tasks_name()}
			value={current?.name ?? ''}
			error={errors.name}
			required
		/>
		<TextareaField
			id="task-command"
			name="command"
			label={m.tasks_command()}
			help={m.tasks_command_help()}
			value={current?.command ?? ''}
			error={errors.command}
			rows={5}
			mono
		/>
		<SelectField
			id="task-app"
			name="appId"
			label={m.tasks_app()}
			help={m.tasks_app_help()}
			options={appOptions}
			error={errors.appId}
			bind:value={
				() => form.appId,
				(v) => {
					form.appId = v;
					const a = apps.find((x) => x.id === v);
					if (a) {
						form.user = a.user;
						form.cwd = a.dir;
					}
				}
			}
		/>
		{#if app}
			<input type="hidden" name="user" value={app.user} />
			<Muted>{m.tasks_app_runs_as({ user: app.user })}</Muted>
		{:else}
			<SelectField
				id="task-user"
				name="user"
				label={m.tasks_user()}
				help={form.user === 'root' ? m.tasks_user_root_help() : m.tasks_user_help()}
				options={userOptions}
				error={errors.user}
				bind:value={form.user}
			/>
		{/if}
		<TextField
			id="task-cwd"
			name="cwd"
			label={m.tasks_cwd()}
			error={errors.cwd}
			bind:value={form.cwd}
			required
		/>
		<ScheduleField
			id="task-schedule"
			name="schedule"
			presetName="preset"
			presetLabel={m.tasks_preset()}
			label={m.tasks_schedule()}
			options={presetOptions}
			presetCron={(p: string) => TASK_PRESETS[p as keyof typeof TASK_PRESETS]}
			presetFor={taskPresetFor}
			saved={current?.schedule ?? TASK_PRESETS.daily}
			savedRuns={current?.nextRuns ?? defaultRuns}
			count={5}
			describe={(times: string[]) => m.tasks_schedule_next({ times: times.join(', ') })}
			emptyHelp={m.tasks_schedule_help()}
			invalidHelp={m.tasks_schedule_invalid()}
			error={errors.schedule}
			required
			testid="task-next"
		/>
		<NumberField
			id="task-timeout"
			name="timeoutMin"
			label={m.tasks_timeout()}
			help={m.tasks_timeout_help()}
			suffix={m.tasks_minutes()}
			min={1}
			max={1440}
			value={String(current?.timeoutMin ?? 60)}
			error={errors.timeoutMin}
		/>
		<SelectField
			id="task-notify"
			name="notify"
			label={m.tasks_notify()}
			options={notifyOptions}
			value={current?.notify ?? 'fail'}
		/>
		<input type="hidden" name="persistent" value={form.persistent ? 'on' : 'off'} />
		<SwitchField id="task-persistent" label={m.tasks_persistent()} bind:checked={form.persistent} />
		<Muted>{m.tasks_persistent_help()}</Muted>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={() => running !== null, (o) => !o && (running = null)}
	title={m.tasks_run_title({ name: running?.name ?? '' })}
	description={m.tasks_run_desc({ user: running?.user ?? '', cwd: running?.cwd ?? '' })}
	action={act('taskRun')}
	fields={{ id: running?.id ?? '' }}
	submitLabel={m.tasks_run_submit()}
	onsuccess={(data) => {
		const name = running?.name ?? '';
		const finished = (data as { finished?: boolean | null } | undefined)?.finished;
		if (finished === true) toast.success(m.tasks_run_ok({ name }));
		else if (finished === false) toast.error(m.tasks_run_failed({ name }));
		else toast.info(m.tasks_run_started({ name }));
		running = null;
	}}
>
	{#if running}
		<CommandBlock command={running.command} label={m.tasks_command()} />
	{/if}
</FormDialog>

<FormDialog
	bind:open={() => deleting !== null, (o) => !o && (deleting = null)}
	title={m.tasks_delete_title({ name: deleting?.name ?? '' })}
	description={deleting?.running
		? `${m.tasks_delete_desc({ name: deleting.name })} ${m.tasks_delete_running()}`
		: m.tasks_delete_desc({ name: deleting?.name ?? '' })}
	action={act('taskDelete')}
	fields={{ id: deleting?.id ?? '' }}
	submitLabel={m.tasks_delete_submit()}
	danger
	onsuccess={() => {
		toast.success(m.tasks_deleted({ name: deleting?.name ?? '' }));
		deleting = null;
	}}
/>

<FormDialog
	bind:open={() => stopping !== null, (o) => !o && (stopping = null)}
	title={m.tasks_stop_title({ name: stopping?.name ?? '' })}
	description={m.tasks_stop_desc()}
	action={act('taskStop')}
	fields={{ id: stopping?.id ?? '' }}
	submitLabel={m.tasks_stop_submit()}
	danger
	onsuccess={() => {
		toast.success(m.tasks_stopped({ name: stopping?.name ?? '' }));
		stopping = null;
	}}
/>

<FormDialog
	bind:open={() => moving !== null, (o) => !o && (moving = null)}
	title={m.tasks_crontab_move_title()}
	description={m.tasks_crontab_move_desc({ file: moving?.file ?? '', line: moving?.line ?? 0 })}
	action={act('taskImport')}
	fields={{ file: moving?.file ?? '', line: String(moving?.line ?? 0), text: moving?.text ?? '' }}
	submitLabel={m.tasks_crontab_move_submit()}
	onsuccess={() => {
		toast.success(m.tasks_crontab_moved());
		moving = null;
	}}
>
	{#if moving}
		<CommandBlock command={moving.text} label={m.tasks_crontab_line()} />
		{#if Object.keys(moving.env).length > 0}
			<CommandBlock
				command={Object.entries(moving.env)
					.map(([k, v]) => `${k}=${v}`)
					.join('\n')}
				label={m.tasks_crontab_env()}
			/>
		{/if}
	{/if}
</FormDialog>

<ViewDialog
	bind:open={() => viewing !== null, (o) => !o && (viewing = null)}
	title={m.tasks_history_title({ name: viewing?.name ?? '' })}
	testid="task-history"
>
	{#if runs.length === 0}
		<Muted>{m.tasks_history_empty()}</Muted>
	{:else}
		<div class="flex min-w-0 flex-col gap-4">
			{#each runs as r (r.id)}
				<div class="flex min-w-0 flex-col gap-2" data-testid="task-run">
					<div class="flex flex-wrap items-center gap-2">
						<StatusBadge tone={r.ok ? 'ok' : 'err'} text={resultText(r)} />
						<Muted as="span">
							{m.tasks_run_at({
								time: r.startedAt ? formatDateTime(r.startedAt) : '',
								took: took(r)
							})}
						</Muted>
					</div>
					{#if r.output.trim()}
						<LogView rows={lines(r.output)} label={m.tasks_output()} class="max-h-48" />
					{/if}
				</div>
			{/each}
		</div>
	{/if}
</ViewDialog>
