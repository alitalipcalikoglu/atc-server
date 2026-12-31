<script lang="ts">
	// How long the panel keeps its own records, the log files and the releases, and when it cleans.
	import TextField from '#lib/components/app/TextField.svelte';
	import { enhance } from '$app/forms';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import {
		LOG_KINDS,
		LOG_LIMITS,
		NIGHTLY_JOBS,
		RELEASE_LIMIT,
		CACHE_LIMIT,
		ROW_CAPS,
		AUDIT_ROWS_MAX,
		DEPLOY_LOGS_WHOLE,
		RECORD_KINDS,
		RECORD_LIMITS,
		type LogField,
		type NightlyJob,
		type RecordKind
	} from '#lib/maintenance.js';
	import { formatNumber } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import { recordLabels } from './record-labels.js';

	let {
		values,
		times,
		form
	}: {
		/** The saved limits, keyed by setting field. */
		values: Record<string, number>;
		/** When the daily jobs run, `HH:MM`. */
		times: Record<NightlyJob, string>;
		form?: {
			fieldErrors?: Record<string, string>;
			values?: Record<string, string>;
			saved?: boolean;
			logsApplied?: boolean;
		};
	} = $props();

	const helps: Record<RecordKind, () => string> = {
		events: m.maintenance_help_events,
		outbox: m.maintenance_help_outbox,
		audit: m.maintenance_help_audit,
		loginAttempts: m.maintenance_help_login_attempts,
		backupRuns: m.maintenance_help_backup_runs,
		deploys: m.maintenance_help_deploys,
		metrics: m.maintenance_help_metrics,
		uptime: m.maintenance_help_uptime
	};
	const jobLabels: Record<NightlyJob, () => string> = {
		maintenance: m.maintenance_time_cleanup,
		updateCheck: m.maintenance_time_updates
	};
	const jobHelps: Record<NightlyJob, () => string> = {
		maintenance: m.maintenance_time_cleanup_help,
		updateCheck: m.maintenance_time_updates_help
	};
	const logFieldLabels: Record<LogField, () => string> = {
		appLogsMaxMb: m.maintenance_field_app_logs_max,
		appLogsKeep: m.maintenance_field_app_logs_keep,
		dockerLogsMaxMb: m.maintenance_field_docker_logs_max,
		journalDays: m.maintenance_field_journal_days,
		journalMaxMb: m.maintenance_field_journal_max
	};
	const logFieldHelps: Record<LogField, () => string> = {
		appLogsMaxMb: m.maintenance_help_app_logs_max,
		appLogsKeep: m.maintenance_help_app_logs_keep,
		dockerLogsMaxMb: m.maintenance_help_docker_logs_max,
		journalDays: m.maintenance_help_journal_days,
		journalMaxMb: m.maintenance_help_journal_max
	};
	const unitOf = (u: 'mb' | 'count' | 'days') =>
		u === 'mb' ? 'MB' : u === 'days' ? m.maintenance_unit_days() : m.maintenance_unit_count();
	const fieldValue = (field: string) => form?.values?.[field] ?? String(values[field]);
	const unit = (kind: RecordKind) =>
		RECORD_LIMITS[kind].unit === 'days' ? m.maintenance_unit_days() : m.maintenance_unit_count();

	const send = new PageSubmit();
</script>

<SectionCard
	title={m.maintenance_limits_title()}
	description={m.maintenance_limits_desc({ time: times.maintenance })}
>
	<form
		method="POST"
		action="?tab=maintenance&/saveMaintenance"
		class="flex flex-col gap-4"
		use:enhance={send.enhance}
	>
		<FormError message={form?.fieldErrors?._form} />
		{#if form?.saved}
			<Notice tone="ok" title={m.maintenance_saved()}>
				{#if form.logsApplied === false}{m.maintenance_logs_not_applied()}{/if}
			</Notice>
		{/if}
		<FieldGroup
			id="mt-records"
			title={m.maintenance_group_records()}
			description={m.maintenance_group_records_desc({
				events: formatNumber(ROW_CAPS.events),
				outbox: formatNumber(ROW_CAPS.outbox),
				audit: formatNumber(AUDIT_ROWS_MAX),
				logins: formatNumber(ROW_CAPS.loginAttempts),
				whole: DEPLOY_LOGS_WHOLE
			})}
		>
			{#each RECORD_KINDS as kind (kind)}
				{@const l = RECORD_LIMITS[kind]}
				<NumberField
					id={`mt-${kind}`}
					name={l.field}
					label={recordLabels[kind]()}
					help={helps[kind]()}
					suffix={unit(kind)}
					min={l.min}
					max={l.max}
					value={fieldValue(l.field)}
					error={form?.fieldErrors?.[l.field]}
				/>
			{/each}
		</FieldGroup>
		<FieldGroup
			id="mt-logs"
			title={m.maintenance_group_logs()}
			description={m.maintenance_group_logs_desc()}
		>
			{#each LOG_KINDS as kind (kind)}
				{#each LOG_LIMITS[kind] as l (l.field)}
					<NumberField
						id={`mt-${l.field}`}
						name={l.field}
						label={logFieldLabels[l.field]()}
						help={logFieldHelps[l.field]()}
						suffix={unitOf(l.unit)}
						min={l.min}
						max={l.max}
						value={fieldValue(l.field)}
						error={form?.fieldErrors?.[l.field]}
					/>
				{/each}
			{/each}
		</FieldGroup>
		<FieldGroup
			id="mt-releases"
			title={m.maintenance_group_releases()}
			description={m.maintenance_group_releases_desc()}
		>
			<NumberField
				id="mt-appReleases"
				name={RELEASE_LIMIT.field}
				label={m.maintenance_field_releases()}
				help={m.maintenance_help_releases()}
				suffix={m.maintenance_unit_releases()}
				min={RELEASE_LIMIT.min}
				max={RELEASE_LIMIT.max}
				value={fieldValue(RELEASE_LIMIT.field)}
				error={form?.fieldErrors?.[RELEASE_LIMIT.field]}
			/>
			<NumberField
				id="mt-appCacheMb"
				name={CACHE_LIMIT.field}
				label={m.maintenance_field_app_cache()}
				help={m.maintenance_help_app_cache()}
				suffix="MB"
				min={CACHE_LIMIT.min}
				max={CACHE_LIMIT.max}
				value={fieldValue(CACHE_LIMIT.field)}
				error={form?.fieldErrors?.[CACHE_LIMIT.field]}
			/>
		</FieldGroup>
		<FieldGroup
			id="mt-times"
			title={m.maintenance_group_times()}
			description={m.maintenance_group_times_desc()}
		>
			{#each NIGHTLY_JOBS as job (job)}
				<TextField
					id={`mt-time-${job}`}
					name={job}
					maxlength={5}
					label={jobLabels[job]()}
					help={jobHelps[job]()}
					value={form?.values?.[job] ?? times[job]}
					error={form?.fieldErrors?.[job]}
					required
				/>
			{/each}
		</FieldGroup>
		<div>
			<LoadingButton type="submit" loading={send.busy}>
				{send.busy ? m.action_saving() : m.action_save()}
			</LoadingButton>
		</div>
	</form>
</SectionCard>
