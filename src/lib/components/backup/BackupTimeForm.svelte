<script lang="ts">
	// When backups run and when they are checked: the form of Backups › Plan, also shown in the
	// panel home's backup dialog. It always posts to the backups page's `plan` action.
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import ScheduleField from '#lib/components/app/ScheduleField.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { checkPresetCron, checkPresetFor, presetCron, presetFor } from '#lib/backups.js';
	import { checkPresetOptions, presetOptions } from '#lib/backup-labels.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		cron: savedCron,
		checkCron: savedCheckCron,
		nextRuns,
		nextCheck,
		onsaved
	}: {
		cron: string;
		checkCron: string;
		/** The saved schedule's next runs (server time), shown until the field is edited. */
		nextRuns: readonly string[];
		nextCheck: string | null;
		onsaved?: () => void;
	} = $props();

	const send = new FormSubmit({
		onok: () => {
			toast.success(m.backup_time_saved());
			onsaved?.();
		}
	});
</script>

<form
	method="POST"
	action={routeAction('/backups', 'plan')}
	class="flex flex-col gap-4"
	data-testid="plan-time-form"
	use:enhance={send.enhance}
>
	<FormError message={send.error ?? undefined} />
	<ScheduleField
		id="plan-cron"
		name="cron"
		presetName="cronPreset"
		presetLabel={m.backup_preset_label()}
		label={m.backup_cron_label()}
		options={presetOptions()}
		{presetCron}
		{presetFor}
		saved={savedCron}
		savedRuns={nextRuns}
		count={2}
		describe={(times: string[]) => m.backup_cron_next({ times: times.join(', ') })}
		emptyHelp={m.backup_cron_help()}
		invalidHelp={m.backup_cron_invalid_preview()}
		error={send.fieldErrors.cron}
		required
		testid="cron-next"
	/>
	<ScheduleField
		id="plan-check-cron"
		name="checkCron"
		presetName="checkPreset"
		presetLabel={m.backup_check_preset_label()}
		label={m.backup_check_cron_label()}
		options={checkPresetOptions()}
		presetCron={checkPresetCron}
		presetFor={checkPresetFor}
		saved={savedCheckCron}
		savedRuns={nextCheck ? [nextCheck] : []}
		count={1}
		describe={(times: string[]) => m.backup_check_cron_next({ time: times[0] })}
		emptyHelp={m.backup_check_cron_help()}
		invalidHelp={m.backup_cron_invalid_preview()}
		error={send.fieldErrors.checkCron}
		testid="check-next"
	/>
	<div class="flex justify-end">
		<LoadingButton type="submit" loading={send.busy} class="tap">
			{m.backup_time_save()}
		</LoadingButton>
	</div>
</form>
