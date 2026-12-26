<script lang="ts">
	// Repairs a repository. Each kind of repair is chosen anew: one of them gives the snapshots new ids.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { act } from '#lib/action-url.js';
	import type { ActiveBackup } from '#lib/backups.js';

	let {
		open = $bindable(false),
		repo,
		onjob
	}: {
		open?: boolean;
		repo: Extract<ActiveBackup, { kind: 'repair' }>;
		onjob: (jobId: string, title: string) => void;
	} = $props();

	let repairWhat = $state('index');
</script>

<FormDialog
	bind:open
	title={m.backup_repair_title({ name: repo.name })}
	description={m.backup_repair_desc()}
	action={act('repair')}
	fields={{ repo: repo.repo }}
	submitLabel={m.backup_repair_submit()}
	onjob={(id: string) => onjob(id, m.jobkind_backup_repair())}
>
	<SelectField
		id="repair-what"
		name="what"
		label={m.backup_repair_what_label()}
		help={m.backup_repair_what_help()}
		options={[
			{ value: 'index', label: m.backup_repair_index() },
			{ value: 'prune', label: m.backup_repair_prune() },
			{ value: 'snapshots', label: m.backup_repair_snapshots() }
		]}
		bind:value={repairWhat}
	/>
</FormDialog>
