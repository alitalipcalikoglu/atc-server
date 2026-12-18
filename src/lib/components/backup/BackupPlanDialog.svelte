<script lang="ts">
	// The backup plan's switch and schedule without leaving the page (panel home): the same parts
	// as Backups › Plan, which keeps the sources and the retention.
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import BackupPlanSwitch from '#lib/components/backup/BackupPlanSwitch.svelte';
	import BackupTimeForm from '#lib/components/backup/BackupTimeForm.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		plan
	}: {
		open?: boolean;
		plan: {
			enabled: boolean;
			cron: string;
			checkCron: string;
			nextRuns: readonly string[];
			nextCheck: string | null;
		};
	} = $props();
</script>

<ViewDialog bind:open title={m.setup_backup_dialog_title()} testid="backup-plan-dialog">
	<div class="flex min-w-0 flex-col gap-4">
		<BackupPlanSwitch enabled={plan.enabled} />
		<BackupTimeForm
			cron={plan.cron}
			checkCron={plan.checkCron}
			nextRuns={plan.nextRuns}
			nextCheck={plan.nextCheck}
		/>
		<Button href={href('/backups?tab=plan')} variant="link" class="tap self-start px-0">
			{m.setup_backup_dialog_more()}
		</Button>
	</div>
</ViewDialog>
