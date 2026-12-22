<script lang="ts">
	import { enhance } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import { act } from '#lib/action-url.js';
	import {
		APP_MEMORY_CLEAR_POINTS,
		HYSTERESIS_POINTS,
		RULE_LIMITS,
		RULE_NUMBERS,
		type RuleFlag,
		type RuleNumber
	} from '#lib/notifications.js';
	import type { NotifyRules } from '#lib/server/notify/events.js';
	import * as m from '#lib/paraglide/messages.js';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import { syncForm } from '#lib/form-sync.svelte.js';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import type { HeartbeatState } from '#lib/server/notify/heartbeat.js';
	import HeartbeatCard from './HeartbeatCard.svelte';

	let { rules, heartbeat }: { rules: NotifyRules; heartbeat: HeartbeatState } = $props();

	const labels: Record<
		RuleNumber,
		{ label: () => string; suffix: () => string; help?: () => string }
	> = {
		diskPercent: {
			label: m.notif_rule_disk,
			suffix: m.notif_unit_percent,
			help: m.notif_rule_disk_help
		},
		cpuPercent: { label: m.notif_rule_cpu, suffix: m.notif_unit_percent },
		memoryPercent: { label: m.notif_rule_memory, suffix: m.notif_unit_percent },
		sustainMinutes: {
			label: m.notif_rule_sustain,
			suffix: m.notif_unit_minutes,
			help: m.notif_rule_sustain_help
		},
		repeatMinutes: {
			label: m.notif_rule_repeat,
			suffix: m.notif_unit_minutes,
			help: m.notif_rule_repeat_help
		},
		certDays: { label: m.notif_rule_cert, suffix: m.notif_unit_days, help: m.notif_rule_cert_help },
		appDiskPercent: {
			label: m.notif_rule_app_disk,
			suffix: m.notif_unit_percent,
			help: m.notif_rule_app_disk_help
		},
		appDiskCriticalPercent: {
			label: m.notif_rule_app_disk_critical,
			suffix: m.notif_unit_percent,
			help: m.notif_rule_app_disk_critical_help
		},
		appMemoryPercent: {
			label: m.notif_rule_app_memory,
			suffix: m.notif_unit_percent,
			help: () => m.notif_rule_app_memory_help({ points: APP_MEMORY_CLEAR_POINTS })
		},
		failedLogins: {
			label: m.notif_rule_logins,
			suffix: m.notif_unit_attempts,
			help: m.notif_rule_logins_help
		}
	};
	const flags: { flag: RuleFlag; label: () => string; desc: () => string }[] = [
		{ flag: 'notifyCrashes', label: m.notif_flag_crashes, desc: m.notif_flag_crashes_desc },
		{ flag: 'notifyDeploys', label: m.notif_flag_deploys, desc: m.notif_flag_deploys_desc },
		{ flag: 'notifyBackups', label: m.notif_flag_backups, desc: m.notif_flag_backups_desc },
		{
			flag: 'notifySecurityUpdates',
			label: m.notif_flag_security,
			desc: m.notif_flag_security_desc
		}
	];

	let values = $state<Record<RuleNumber, string>>({
		diskPercent: '',
		cpuPercent: '',
		memoryPercent: '',
		sustainMinutes: '',
		repeatMinutes: '',
		certDays: '',
		appDiskPercent: '',
		appDiskCriticalPercent: '',
		appMemoryPercent: '',
		failedLogins: ''
	});
	let language = $state('tr');
	let quietFrom = $state('');
	let quietTo = $state('');
	const hours = Array.from({ length: 24 }, (_, h) => ({
		value: String(h),
		label: `${String(h).padStart(2, '0')}:00`
	}));
	const send = new FormSubmit({ onok: () => toast.success(m.notif_rules_saved()) });

	// the saved rules refresh the form, when they really changed: a reload of the page brings the
	// same rules as a new object, and would wipe a number half typed
	syncForm(
		() => rules,
		(saved) => {
			for (const k of RULE_NUMBERS) values[k] = String(saved[k]);
			language = saved.language;
			quietFrom = saved.quietFrom === null ? '' : String(saved.quietFrom);
			quietTo = saved.quietTo === null ? '' : String(saved.quietTo);
		}
	);
</script>

<SectionCard
	title={m.notif_thresholds_title()}
	description={m.notif_thresholds_desc({ points: HYSTERESIS_POINTS })}
>
	<form
		method="POST"
		action={act('rulesSave')}
		class="flex flex-col gap-4"
		data-testid="rules-form"
		novalidate
		use:enhance={send.enhance}
	>
		<FormError message={send.error ?? undefined} />
		<div class="grid gap-4 md:grid-cols-2">
			{#each RULE_NUMBERS as k (k)}
				<NumberField
					id="rule-{k}"
					name={k}
					label={labels[k].label()}
					suffix={labels[k].suffix()}
					help={labels[k].help?.()}
					error={send.fieldErrors[k]}
					min={RULE_LIMITS[k].min}
					max={RULE_LIMITS[k].max}
					bind:value={values[k]}
					required
				/>
			{/each}
			<SelectField
				id="rule-language"
				name="language"
				label={m.notif_rule_language()}
				help={m.notif_rule_language_help()}
				options={[
					{ value: 'tr', label: m.locale_name_tr() },
					{ value: 'en', label: m.locale_name_en() }
				]}
				bind:value={language}
			/>
			<SelectField
				id="rule-quiet-from"
				name="quietFrom"
				label={m.notif_rule_quiet_from()}
				help={m.notif_rule_quiet_help()}
				error={send.fieldErrors.quietFrom}
				options={[{ value: '', label: m.notif_rule_quiet_off() }, ...hours]}
				bind:value={quietFrom}
			/>
			{#if quietFrom !== ''}
				<SelectField
					id="rule-quiet-to"
					name="quietTo"
					label={m.notif_rule_quiet_to()}
					error={send.fieldErrors.quietTo}
					options={hours}
					bind:value={quietTo}
				/>
			{/if}
		</div>
		<div class="flex justify-end">
			<LoadingButton type="submit" loading={send.busy} class="tap">{m.action_save()}</LoadingButton>
		</div>
	</form>
</SectionCard>

<SectionCard title={m.notif_flags_title()} description={m.notif_flags_desc()} layout="rows">
	{#each flags as f (f.flag)}
		<SwitchRow
			label={f.label()}
			description={f.desc()}
			checked={rules[f.flag]}
			live={{
				action: 'ruleFlag',
				fields: (on) => ({ flag: f.flag, value: String(on) }),
				done: () => m.notif_flag_saved({ name: f.label() })
			}}
		/>
	{/each}
</SectionCard>

<HeartbeatCard state={heartbeat} />
