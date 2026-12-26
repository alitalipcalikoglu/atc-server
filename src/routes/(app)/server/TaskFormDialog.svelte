<script lang="ts">
	// A scheduled task: made new, or changed.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import ScheduleField from '#lib/components/app/ScheduleField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import {
		TASK_NOTIFY,
		TASK_PRESETS,
		TASK_USER,
		taskHome,
		taskPresetFor,
		type TaskView,
		taskFirstUser,
		type TaskAppChoice
	} from '#lib/tasks.js';
	import { notifyLabels, presetLabels } from '#lib/tasks-labels.js';
	import { untrack } from 'svelte';

	let {
		open = $bindable(false),
		task,
		apps,
		users,
		homes,
		defaultRuns
	}: {
		open?: boolean;
		/** The task that is changed; null for a new one. */
		task: TaskView | null;
		apps: readonly TaskAppChoice[];
		users: readonly string[];
		/** Home folder of each user. */
		homes: Readonly<Record<string, string>>;
		defaultRuns: readonly string[];
	} = $props();

	const start = untrack(() => {
		if (task)
			return { appId: task.appId, user: task.user, cwd: task.cwd, persistent: task.persistent };
		const user = taskFirstUser(users);
		return { appId: '', user, cwd: taskHome(user, homes), persistent: false };
	});
	let form = $state(start);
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
</script>

<FormDialog
	bind:open
	title={task ? m.tasks_edit_title({ name: task.name }) : m.tasks_new_title()}
	description={m.tasks_form_desc()}
	action={act('taskSave')}
	fields={{ id: task?.id ?? '' }}
	submitLabel={task ? m.action_save() : m.tasks_create()}
	onsuccess={() => toast.success(task ? m.tasks_saved({ name: task.name }) : m.tasks_created())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="task-name"
			name="name"
			label={m.tasks_name()}
			value={task?.name ?? ''}
			error={errors.name}
			required
		/>
		<TextareaField
			id="task-command"
			name="command"
			label={m.tasks_command()}
			help={m.tasks_command_help()}
			value={task?.command ?? ''}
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
			saved={task?.schedule ?? TASK_PRESETS.daily}
			savedRuns={task?.nextRuns ?? defaultRuns}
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
			value={String(task?.timeoutMin ?? 60)}
			error={errors.timeoutMin}
		/>
		<SelectField
			id="task-notify"
			name="notify"
			label={m.tasks_notify()}
			options={notifyOptions}
			value={task?.notify ?? 'fail'}
		/>
		<input type="hidden" name="persistent" value={form.persistent ? 'on' : 'off'} />
		<SwitchField id="task-persistent" label={m.tasks_persistent()} bind:checked={form.persistent} />
		<Muted>{m.tasks_persistent_help()}</Muted>
	{/snippet}
</FormDialog>
