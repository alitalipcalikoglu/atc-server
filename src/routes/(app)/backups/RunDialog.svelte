<script lang="ts">
	// Starts a backup, or a check of what is kept.
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { untrack } from 'svelte';
	import { act } from '#lib/action-url.js';
	import type { BackupData } from '#lib/server/backup/backup-view.js';

	let {
		open = $bindable(false),
		what,
		repo,
		data,
		onjob
	}: {
		open?: boolean;
		what: 'run' | 'check';
		/** The repository whose menu was used. */
		repo: string | undefined;
		data: BackupData;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	// the repositories it runs on: the one whose menu was used, else the scheduled ones
	let targets = $state<string[]>(
		untrack(() => {
			const scheduled = data.repos.filter((r) => r.scheduled);
			return repo ? [repo] : (scheduled.length ? scheduled : data.repos).map((r) => r.id);
		})
	);
	const dbCount = $derived(data.plan.includeDatabases ? data.databases.length : 0);
	const stops = $derived(data.pause.chosen.filter((c) => !c.gone).length);
</script>

{#snippet targetFields()}
	{#if data.repos.length > 1}
		<fieldset class="min-w-0">
			<legend class="mb-1 text-sm font-medium">{m.backup_repos_title()}</legend>
			<CheckboxList
				id="repo-target"
				name="repos"
				options={data.repos.map((r) => ({ value: r.id, label: r.name }))}
				bind:selected={targets}
			/>
		</fieldset>
	{:else}
		<input type="hidden" name="repos" value={targets.join(',')} />
	{/if}
{/snippet}

{#if what === 'run'}
	<FormDialog
		bind:open
		title={m.backup_run_confirm_title()}
		description={[
			m.backup_run_confirm_desc({
				paths: data.selection.paths.join(', '),
				databases: dbCount
			}),
			...(data.plan.includeDocker ? [m.backup_run_docker()] : []),
			stops ? m.backup_run_stops({ count: stops }) : m.backup_run_keeps()
		].join(' ')}
		action={act('run')}
		submitLabel={m.backup_run_submit()}
		onjob={(id: string) => onjob(id, m.backup_job_run())}
	>
		{@render targetFields()}
	</FormDialog>
{:else}
	<FormDialog
		bind:open
		title={m.backup_check_confirm_title()}
		description={m.backup_check_confirm_desc()}
		action={act('check')}
		submitLabel={m.backup_check_submit()}
		onjob={(id: string) => onjob(id, m.backup_job_check())}
	>
		{@render targetFields()}
	</FormDialog>
{/if}
