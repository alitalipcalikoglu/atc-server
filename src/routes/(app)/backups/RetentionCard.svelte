<script lang="ts">
	// How many backups stay: a ready choice, or a number for each rhythm.
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		POLICY_FIELDS,
		POLICY_MAX,
		retentionPresetFor,
		retentionPresetPolicy,
		retentionSummary,
		type PolicyField,
		type PolicyValues
	} from '#lib/backups.js';
	import { retentionPresetOptions } from '#lib/backup-labels.js';
	import type { PlanView } from '#lib/server/backup/backup-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	let { plan }: { plan: PlanView } = $props();

	const retention = new FormSubmit({ onok: () => toast.success(m.backup_retention_saved()) });
	let policy = $state<Record<PolicyField, string>>({
		keepLast: '',
		keepHourly: '',
		keepDaily: '',
		keepWeekly: '',
		keepMonthly: '',
		keepYearly: ''
	});
	syncForm(
		() => plan,
		(p) => {
			for (const f of POLICY_FIELDS) policy[f] = String(p.policy[f]);
		}
	);

	const numbers = $derived(
		Object.fromEntries(POLICY_FIELDS.map((f) => [f, Number(policy[f]) || 0])) as PolicyValues
	);
	const retentionPreset = $derived(retentionPresetFor(numbers));
	const applyRetentionPreset = (id: string) => {
		const values = retentionPresetPolicy(id);
		if (values) for (const f of POLICY_FIELDS) policy[f] = String(values[f]);
	};
	const policyTexts: Record<PolicyField, [label: () => string, help: () => string]> = {
		keepLast: [m.backup_policy_last, m.backup_policy_last_help],
		keepHourly: [m.backup_policy_hourly, m.backup_policy_hourly_help],
		keepDaily: [m.backup_policy_daily, m.backup_policy_daily_help],
		keepWeekly: [m.backup_policy_weekly, m.backup_policy_weekly_help],
		keepMonthly: [m.backup_policy_monthly, m.backup_policy_monthly_help],
		keepYearly: [m.backup_policy_yearly, m.backup_policy_yearly_help]
	};
</script>

<SectionCard title={m.backup_retention_title()} description={m.backup_retention_desc()}>
	<form
		method="POST"
		action={act('plan')}
		class="flex flex-col gap-4"
		data-testid="plan-retention-form"
		use:enhance={retention.enhance}
	>
		<FormError message={retention.error ?? undefined} />
		<SelectField
			id="plan-retention-preset"
			name="retentionPreset"
			label={m.backup_retention_preset_label()}
			options={retentionPresetOptions()}
			bind:value={() => retentionPreset, applyRetentionPreset}
		/>
		<div class="grid grid-cols-2 gap-4 md:grid-cols-3">
			{#each POLICY_FIELDS as f (f)}
				<NumberField
					id="plan-{f}"
					name={f}
					label={policyTexts[f][0]()}
					help={policyTexts[f][1]()}
					error={retention.fieldErrors[f]}
					min={0}
					max={POLICY_MAX}
					bind:value={policy[f]}
					required
				/>
			{/each}
		</div>
		{#if retention.fieldErrors.keepLast}
			<p class="text-sm text-destructive">{retention.fieldErrors.keepLast}</p>
		{/if}
		<p class="rounded-md bg-muted px-3 py-2 text-sm" data-testid="retention-summary">
			{retentionSummary(numbers)}
		</p>
		<div class="flex justify-end">
			<LoadingButton type="submit" loading={retention.busy} class="tap">
				{m.backup_retention_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>
