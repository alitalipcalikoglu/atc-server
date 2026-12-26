<script lang="ts">
	// The runs of a task. It opens once they are here, so it has its final size from the start.
	import LogView from '#lib/components/app/LogView.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { formatDateTime, runLength } from '#lib/format.js';
	import type { TaskRunView, TaskView } from '#lib/tasks.js';
	import { taskResultLabel } from '#lib/tasks-labels.js';

	let {
		open = $bindable(false),
		task,
		runs
	}: {
		open?: boolean;
		task: TaskView;
		runs: readonly TaskRunView[];
	} = $props();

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

<ViewDialog bind:open title={m.tasks_history_title({ name: task.name })} testid="task-history">
	{#if runs.length === 0}
		<Muted>{m.tasks_history_empty()}</Muted>
	{:else}
		<div class="flex min-w-0 flex-col gap-4">
			{#each runs as r (r.id)}
				<div class="flex min-w-0 flex-col gap-2" data-testid="task-run">
					<div class="flex flex-wrap items-center gap-2">
						<StatusBadge tone={r.ok ? 'ok' : 'err'} text={taskResultLabel(r)} />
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
