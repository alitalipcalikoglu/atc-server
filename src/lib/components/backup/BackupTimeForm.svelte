<script lang="ts">
	// When backups run and when they are checked: the form of Backups › Plan, also shown in the
	// panel home's backup dialog. It always posts to the backups page's `plan` action.
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { routeAction } from '#lib/action-url.js';
	import { checkPresetCron, checkPresetFor, presetCron, presetFor } from '#lib/backups.js';
	import { checkPresetOptions, presetOptions } from '#lib/backup-labels.js';
	import { cronPreview } from '#lib/cron-preview.svelte.js';
	import { formatDateTime } from '#lib/format.js';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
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

	let cron = $state('');
	let preset = $state('custom');
	let checkCron = $state('');
	let checkPreset = $state('custom');
	syncForm(
		() => [savedCron, savedCheckCron] as const,
		([c, k]) => {
			cron = c;
			preset = presetFor(c);
			checkCron = k;
			checkPreset = checkPresetFor(k);
		}
	);

	// the next runs follow the form while it is edited, before it is saved
	const runsPreview = cronPreview(
		() => cron,
		() => ({ expr: savedCron, runs: [...nextRuns] }),
		2
	);
	const checkPreview = cronPreview(
		() => checkCron,
		() => ({ expr: savedCheckCron, runs: nextCheck ? [nextCheck] : [] }),
		1
	);
	const cronHelp = $derived(
		!runsPreview.valid
			? m.backup_cron_invalid_preview()
			: runsPreview.runs.length > 0
				? m.backup_cron_next({ times: runsPreview.runs.map(formatDateTime).join(', ') })
				: m.backup_cron_help()
	);
	const checkHelp = $derived(
		!checkPreview.valid
			? m.backup_cron_invalid_preview()
			: checkPreview.runs[0]
				? m.backup_check_cron_next({ time: formatDateTime(checkPreview.runs[0]) })
				: m.backup_check_cron_help()
	);
</script>

<form
	method="POST"
	action={routeAction('/backups', 'plan')}
	class="flex flex-col gap-4"
	data-testid="plan-time-form"
	use:enhance={send.enhance}
>
	<FormError message={send.error ?? undefined} />
	<SelectField
		id="plan-preset"
		name="cronPreset"
		label={m.backup_preset_label()}
		options={presetOptions()}
		bind:value={
			() => preset,
			(v) => {
				preset = v;
				const c = presetCron(v);
				if (c) cron = c;
			}
		}
	/>
	{#if preset === 'custom'}
		<TextField
			id="plan-cron"
			name="cron"
			label={m.backup_cron_label()}
			help={cronHelp}
			error={send.fieldErrors.cron}
			bind:value={cron}
			required
		/>
	{:else}
		<input type="hidden" name="cron" value={cron} />
		<Muted data-testid="cron-next">{cronHelp}</Muted>
	{/if}
	<SelectField
		id="plan-check-preset"
		name="checkPreset"
		label={m.backup_check_preset_label()}
		options={checkPresetOptions()}
		bind:value={
			() => checkPreset,
			(v) => {
				checkPreset = v;
				const c = checkPresetCron(v);
				if (c !== undefined) checkCron = c;
			}
		}
	/>
	{#if checkPreset === 'custom'}
		<TextField
			id="plan-check-cron"
			name="checkCron"
			label={m.backup_check_cron_label()}
			help={checkHelp}
			error={send.fieldErrors.checkCron}
			bind:value={checkCron}
		/>
	{:else}
		<input type="hidden" name="checkCron" value={checkCron} />
		{#if checkCron}
			<Muted data-testid="check-next">{checkHelp}</Muted>
		{/if}
	{/if}
	<div class="flex justify-end">
		<LoadingButton type="submit" loading={send.busy} class="tap">
			{m.backup_time_save()}
		</LoadingButton>
	</div>
</form>
