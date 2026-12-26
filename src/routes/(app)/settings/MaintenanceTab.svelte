<script lang="ts">
	// Settings › Maintenance: how long the panel keeps its own records and a way to prune them now.
	import { sizeLabel } from '#lib/size-label.js';
	import TextField from '#lib/components/app/TextField.svelte';
	import { enhance } from '$app/forms';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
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
		type LogKind,
		type NightlyJob,
		type RecordKind
	} from '#lib/maintenance.js';
	import { formatBytes, formatDateTime, formatNumber } from '#lib/format.js';
	import { clearedText } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogUsage } from '#lib/server/panel/log-maintenance.js';
	import type { RecordStatus } from '#lib/server/panel/maintenance.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { PageSubmit } from '#lib/form-submit.svelte.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	type Values = Record<string, number>;
	let {
		values,
		times,
		status,
		logs,
		restores,
		cacheBytes = null,
		form
	}: {
		/** The saved limits, keyed by setting field. */
		values: Values;
		/** When the daily jobs run, `HH:MM`. */
		times: Record<NightlyJob, string>;
		status: RecordStatus[];
		/** Disk use of the log files; null when the agent could not tell. */
		logs: LogUsage | null;
		/** Finished backup restores still on disk; null when the agent could not tell. */
		restores: { count: number; bytes: number; files: number } | null;
		/** What restic keeps of the repositories on the system disk; null when nobody could tell. */
		cacheBytes?: number | null;
		form?: {
			fieldErrors?: Record<string, string>;
			values?: Record<string, string>;
			saved?: boolean;
			logsApplied?: boolean;
		};
	} = $props();

	const labels: Record<RecordKind, () => string> = {
		events: m.maintenance_kind_events,
		outbox: m.maintenance_kind_outbox,
		audit: m.maintenance_kind_audit,
		loginAttempts: m.maintenance_kind_login_attempts,
		backupRuns: m.maintenance_kind_backup_runs,
		deploys: m.maintenance_kind_deploys,
		metrics: m.maintenance_kind_metrics,
		uptime: m.maintenance_kind_uptime
	};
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
	const logLabels: Record<LogKind, () => string> = {
		apps: m.maintenance_log_apps,
		docker: m.maintenance_log_docker,
		journal: m.maintenance_log_journal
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
	const logBytes = (kind: LogKind): number | null =>
		logs === null
			? 0
			: kind === 'apps'
				? logs.appsBytes
				: kind === 'docker'
					? logs.dockerBytes
					: logs.journalBytes;
	const logLimitText = (kind: LogKind): string =>
		kind === 'apps'
			? m.maintenance_log_limit_apps({ mb: values.appLogsMaxMb, keep: values.appLogsKeep })
			: kind === 'docker'
				? m.maintenance_log_limit_docker({ mb: values.dockerLogsMaxMb })
				: m.maintenance_log_limit_journal({ days: values.journalDays, mb: values.journalMaxMb });
	type LogEntry = {
		kind: LogKind | 'restores' | 'cache';
		label: string;
		bytes: number | null;
		limit: string;
	};
	/** The log files, and the finished restores that take disk space beside them. */
	const logEntries = $derived<LogEntry[]>([
		...LOG_KINDS.map((kind) => ({
			kind,
			label: logLabels[kind](),
			bytes: logBytes(kind),
			limit: logLimitText(kind)
		})),
		...(restores
			? [
					{
						kind: 'restores' as const,
						label: m.maintenance_restores(),
						bytes: restores.bytes,
						limit: m.maintenance_restores_limit({ count: restores.count })
					}
				]
			: []),
		...(cacheBytes
			? [
					{
						kind: 'cache' as const,
						label: m.maintenance_cache(),
						bytes: cacheBytes,
						limit: m.maintenance_cache_limit()
					}
				]
			: [])
	]);
	const fieldValue = (field: string) => form?.values?.[field] ?? String(values[field]);
	const unit = (kind: RecordKind) =>
		RECORD_LIMITS[kind].unit === 'days' ? m.maintenance_unit_days() : m.maintenance_unit_count();
	const limitText = (s: RecordStatus) =>
		RECORD_LIMITS[s.kind].unit === 'days'
			? m.maintenance_limit_days({ days: s.limit })
			: m.maintenance_limit_count({ count: s.limit });

	const send = new PageSubmit();
	const totalStale = $derived(status.reduce((a, s) => a + s.stale, 0));

	const pruned = (data: Record<string, unknown>): string =>
		m.maintenance_pruned({ count: Number(data.deleted ?? 0) });
</script>

{#snippet recordKind(s: RecordStatus)}
	{labels[s.kind]()}
	<div class="text-xs text-muted-foreground">{limitText(s)}</div>
{/snippet}

{#snippet logKind(l: LogEntry)}
	{l.label}
	<div class="text-xs text-muted-foreground md:hidden">{l.limit}</div>
{/snippet}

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
					label={labels[kind]()}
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

<SectionCard
	title={m.maintenance_records_title()}
	description={m.maintenance_records_desc()}
	data-testid="maintenance-records"
>
	{#snippet tools()}
		<RefreshButton scope="settings" />
		{#if totalStale > 0}
			<ConfirmForm
				action="?tab=maintenance&/pruneAllRecords"
				iconComponent={EraserIcon}
				label={m.maintenance_prune_all()}
				title={m.maintenance_prune_all_title()}
				description={m.maintenance_prune_all_desc({ count: totalStale })}
				confirmLabel={m.maintenance_prune_confirm()}
				done={pruned}
			/>
		{/if}
	{/snippet}

	<RecordTable
		label={m.maintenance_records_title()}
		items={status}
		rowKey={(s: RecordStatus) => s.kind}
		row={(s: RecordStatus) => ({
			'data-testid': 'record-row',
			'data-kind': s.kind,
			'data-stale': s.stale
		})}
		columns={[
			{ label: m.maintenance_col_kind(), main: true, wrap: true, cell: recordKind },
			{
				label: m.maintenance_col_count(),
				hideBelow: 'sm',
				right: true,
				text: (s: RecordStatus) => s.count
			},
			{
				label: m.maintenance_col_oldest(),
				hideBelow: 'md',
				text: (s: RecordStatus) => (s.oldest ? formatDateTime(s.oldest) : '—')
			},
			{ label: m.maintenance_col_stale(), right: true, text: (s: RecordStatus) => s.stale }
		]}
	>
		{#snippet actions(s: RecordStatus)}
			{#if s.stale > 0}
				<ConfirmForm
					action="?tab=maintenance&/pruneRecords"
					fields={{ kind: s.kind }}
					label={m.maintenance_prune()}
					title={m.maintenance_prune_title({ kind: labels[s.kind]() })}
					description={m.maintenance_prune_desc({ count: s.stale, limit: limitText(s) })}
					confirmLabel={m.maintenance_prune_confirm()}
					done={pruned}
				/>
			{:else}
				<Muted as="span">{m.maintenance_clean()}</Muted>
			{/if}
		{/snippet}
	</RecordTable>
</SectionCard>

<SectionCard
	title={m.maintenance_logs_title()}
	description={m.maintenance_logs_desc()}
	data-testid="maintenance-logs"
>
	{#snippet tools()}
		<RefreshButton scope="settings" />
	{/snippet}

	{#if logs === null}
		<FormError message={m.maintenance_logs_unavailable()} />
	{:else}
		{#if logs.skipped?.length}
			<Notice tone="warn" title={m.maintenance_logs_skipped_title()} testid="logs-skipped">
				{m.maintenance_logs_skipped({ apps: logs.skipped.join(', ') })}
			</Notice>
		{/if}
		<RecordTable
			label={m.maintenance_logs_title()}
			items={logEntries}
			rowKey={(l: LogEntry) => l.kind}
			row={(l: LogEntry) =>
				l.kind === 'restores'
					? { 'data-testid': 'restores-row', 'data-count': restores?.count }
					: l.kind === 'cache'
						? { 'data-testid': 'cache-row' }
						: { 'data-testid': 'log-row', 'data-kind': l.kind }}
			columns={[
				{ label: m.maintenance_col_kind(), main: true, wrap: true, cell: logKind },
				{
					label: m.maintenance_col_size(),
					right: true,
					text: (l: LogEntry) => sizeLabel(l.bytes)
				},
				{ label: m.maintenance_col_limit(), hideBelow: 'md', text: (l: LogEntry) => l.limit }
			]}
		>
			{#snippet actions(l: LogEntry)}
				{#if l.kind === 'cache'}
					<ConfirmForm
						action="?tab=maintenance&/clearLogs"
						fields={{ target: 'cache' }}
						label={m.maintenance_log_clear()}
						title={m.maintenance_cache_clear_title()}
						description={m.maintenance_cache_clear_desc({ size: sizeLabel(l.bytes) })}
						confirmLabel={m.maintenance_log_clear_confirm()}
						done={() => m.maintenance_cache_cleared()}
					/>
				{:else if l.kind !== 'restores'}
					<ConfirmForm
						action="?tab=maintenance&/clearLogs"
						fields={{ target: l.kind }}
						label={m.maintenance_log_clear()}
						title={m.maintenance_log_clear_title({ kind: l.label })}
						description={m.maintenance_log_clear_desc({ size: sizeLabel(l.bytes) })}
						confirmLabel={m.maintenance_log_clear_confirm()}
						done={clearedText}
					/>
				{:else if restores && restores.count > 0}
					<ConfirmForm
						action="?tab=maintenance&/clearLogs"
						fields={{ target: 'restores' }}
						label={m.maintenance_log_clear()}
						title={m.maintenance_restores_clear_title()}
						description={m.maintenance_restores_clear_desc({
							count: restores.count,
							size: formatBytes(restores.bytes)
						})}
						confirmLabel={m.maintenance_log_clear_confirm()}
						done={(data: Record<string, unknown>) =>
							m.maintenance_restores_cleared({ count: Number(data.deleted ?? 0) })}
					/>
				{/if}
			{/snippet}
		</RecordTable>
	{/if}
</SectionCard>
