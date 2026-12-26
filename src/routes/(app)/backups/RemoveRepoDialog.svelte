<script lang="ts">
	// Lets a repository go; deleting its files too is asked for anew every time.
	import CheckboxList from '#lib/components/app/CheckboxList.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import type { ActiveBackup } from '#lib/backups.js';
	import { jobIdOf } from '#lib/job-id.js';

	let {
		open = $bindable(false),
		repo,
		onjob
	}: {
		open?: boolean;
		repo: Extract<ActiveBackup, { kind: 'remove' }>;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	let wipe = $state<'files'[]>([]);
</script>

<FormDialog
	bind:open
	danger
	title={m.backup_remove_title({ name: repo.name })}
	description={wipe.length
		? m.backup_wipe_desc({ target: repo.target })
		: m.backup_remove_desc({ target: repo.target })}
	action={act('remove')}
	fields={{ repo: repo.repo }}
	submitLabel={wipe.length ? m.backup_wipe_submit() : m.backup_remove_submit()}
	onjob={(id: string) => onjob(id, m.jobkind_backup_wipe())}
	onsuccess={(d: Record<string, unknown>) => {
		if (!jobIdOf(d)) toast.success(m.backup_removed());
	}}
>
	{#if repo.local}
		<CheckboxList
			id="repo-wipe"
			name="wipe"
			options={[{ value: 'files', label: m.backup_wipe_label() }]}
			bind:selected={wipe}
		/>
	{/if}
</FormDialog>
