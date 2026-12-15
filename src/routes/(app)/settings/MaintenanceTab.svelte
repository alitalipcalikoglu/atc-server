<script lang="ts">
	// Settings › Maintenance: how long the panel keeps its own records and a way to prune them now.
	import { enhance } from '$app/forms';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import { toast } from 'svelte-sonner';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import NumberField from '#lib/components/app/NumberField.svelte';
	import FieldGroup from '#lib/components/app/FieldGroup.svelte';
	import {
		LOG_KINDS,
		LOG_LIMITS,
		MAINTENANCE_TIME,
		RECORD_KINDS,
		RECORD_LIMITS,
		type LogKind,
		type RecordKind
	} from '#lib/maintenance.js';
	import { formatBytes, formatDateTime } from '#lib/format.js';
	import { reportLogClear } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ActionOutcome } from '#lib/services.js';
	import type { LogUsage } from '#lib/server/log-maintenance.js';
	import type { RecordStatus } from '#lib/server/maintenance.js';
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';

	type Values = Record<string, number>;
	let {
		values,
		status,
		logs,
		restores,
		form
	}: {
		/** The saved limits, keyed by setting field. */
		values: Values;
		status: RecordStatus[];
		/** Disk use of the log files; null when the agent could not tell. */
		logs: LogUsage | null;
		/** Finished backup restores still on disk; null when the agent could not tell. */
		restores: { count: number; bytes: number; files: number } | null;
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
		metrics: m.maintenance_kind_metrics
	};
	const helps: Record<RecordKind, () => string> = {
		events: m.maintenance_help_events,
		outbox: m.maintenance_help_outbox,
		audit: m.maintenance_help_audit,
		loginAttempts: m.maintenance_help_login_attempts,
		backupRuns: m.maintenance_help_backup_runs,
		deploys: m.maintenance_help_deploys,
		metrics: m.maintenance_help_metrics
	};
	const logLabels: Record<LogKind, () => string> = {
		apps: m.maintenance_log_apps,
		docker: m.maintenance_log_docker,
		journal: m.maintenance_log_journal
	};
	const logFieldLabels: Record<string, () => string> = {
		appLogsMaxMb: m.maintenance_field_app_logs_max,
		appLogsKeep: m.maintenance_field_app_logs_keep,
		dockerLogsMaxMb: m.maintenance_field_docker_logs_max,
		journalDays: m.maintenance_field_journal_days,
		journalMaxMb: m.maintenance_field_journal_max
	};
	const logFieldHelps: Record<string, () => string> = {
		appLogsMaxMb: m.maintenance_help_app_logs_max,
		appLogsKeep: m.maintenance_help_app_logs_keep,
		dockerLogsMaxMb: m.maintenance_help_docker_logs_max,
		journalDays: m.maintenance_help_journal_days,
		journalMaxMb: m.maintenance_help_journal_max
	};
	const unitOf = (u: 'mb' | 'count' | 'days') =>
		u === 'mb' ? 'MB' : u === 'days' ? m.maintenance_unit_days() : m.maintenance_unit_count();
	const logBytes = (kind: LogKind): number =>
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
	const fieldValue = (field: string) => form?.values?.[field] ?? String(values[field]);
	const unit = (kind: RecordKind) =>
		RECORD_LIMITS[kind].unit === 'days' ? m.maintenance_unit_days() : m.maintenance_unit_count();
	const limitText = (s: RecordStatus) =>
		RECORD_LIMITS[s.kind].unit === 'days'
			? m.maintenance_limit_days({ days: s.limit })
			: m.maintenance_limit_count({ count: s.limit });

	let saving = $state(false);
	const totalStale = $derived(status.reduce((a, s) => a + s.stale, 0));

	function report(r: ActionOutcome): void {
		if (r.type === 'success' && r.data?.ok)
			toast.success(m.maintenance_pruned({ count: Number(r.data.deleted ?? 0) }));
		else if (r.type === 'success' && typeof r.data?.error === 'string') toast.error(r.data.error);
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.maintenance_limits_title()}</h2></Card.Title>
		<Card.Description>{m.maintenance_limits_desc({ time: MAINTENANCE_TIME })}</Card.Description>
	</Card.Header>
	<Card.Content>
		<form
			method="POST"
			action="?tab=maintenance&/saveMaintenance"
			class="flex flex-col gap-4"
			use:enhance={() => {
				saving = true;
				return async ({ update }) => {
					await update({ reset: false });
					saving = false;
				};
			}}
		>
			<FormError message={form?.fieldErrors?._form} />
			{#if form?.saved}
				<Alert.Root role="status">
					<CircleCheckIcon />
					<Alert.Title>{m.maintenance_saved()}</Alert.Title>
					{#if form.logsApplied === false}
						<Alert.Description>{m.maintenance_logs_not_applied()}</Alert.Description>
					{/if}
				</Alert.Root>
			{/if}
			<FieldGroup
				id="mt-records"
				title={m.maintenance_group_records()}
				description={m.maintenance_group_records_desc()}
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
			<div>
				<LoadingButton type="submit" loading={saving}>
					{saving ? m.action_saving() : m.action_save()}
				</LoadingButton>
			</div>
		</form>
	</Card.Content>
</Card.Root>

<Card.Root data-testid="maintenance-records">
	<ListHeader title={m.maintenance_records_title()} description={m.maintenance_records_desc()}>
		<RefreshButton scope="settings" />
		{#if totalStale > 0}
			<ConfirmForm
				action="?tab=maintenance&/pruneAllRecords"
				iconComponent={EraserIcon}
				label={m.maintenance_prune_all()}
				title={m.maintenance_prune_all_title()}
				description={m.maintenance_prune_all_desc({ count: totalStale })}
				confirmLabel={m.maintenance_prune_confirm()}
				onresult={report}
			/>
		{/if}
	</ListHeader>
	<Card.Content>
		<Table.Root aria-label={m.maintenance_records_title()}>
			<Table.Header>
				<Table.Row>
					<Table.Head>{m.maintenance_col_kind()}</Table.Head>
					<Table.Head class="hidden text-right sm:table-cell">
						{m.maintenance_col_count()}
					</Table.Head>
					<Table.Head class="hidden md:table-cell">{m.maintenance_col_oldest()}</Table.Head>
					<Table.Head class="text-right">{m.maintenance_col_stale()}</Table.Head>
					<Table.Head class="text-right">
						<span class="sr-only">{m.sites_col_actions()}</span>
					</Table.Head>
				</Table.Row>
			</Table.Header>
			<Table.Body>
				{#each status as s (s.kind)}
					<Table.Row data-testid="record-row" data-kind={s.kind} data-stale={s.stale}>
						<Table.Cell class="max-sm:max-w-40 max-sm:whitespace-normal">
							{labels[s.kind]()}
							<div class="text-xs text-muted-foreground">{limitText(s)}</div>
						</Table.Cell>
						<Table.Cell class="hidden text-right whitespace-nowrap sm:table-cell">
							{s.count}
						</Table.Cell>
						<Table.Cell class="hidden whitespace-nowrap md:table-cell">
							{s.oldest ? formatDateTime(s.oldest) : '—'}
						</Table.Cell>
						<Table.Cell class="text-right whitespace-nowrap">{s.stale}</Table.Cell>
						<Table.Cell class="text-right whitespace-nowrap">
							{#if s.stale > 0}
								<ConfirmForm
									action="?tab=maintenance&/pruneRecords"
									fields={{ kind: s.kind }}
									label={m.maintenance_prune()}
									title={m.maintenance_prune_title({ kind: labels[s.kind]() })}
									description={m.maintenance_prune_desc({ count: s.stale, limit: limitText(s) })}
									confirmLabel={m.maintenance_prune_confirm()}
									onresult={report}
								/>
							{:else}
								<span class="text-sm text-muted-foreground">{m.maintenance_clean()}</span>
							{/if}
						</Table.Cell>
					</Table.Row>
				{/each}
			</Table.Body>
		</Table.Root>
	</Card.Content>
</Card.Root>

<Card.Root data-testid="maintenance-logs">
	<ListHeader title={m.maintenance_logs_title()} description={m.maintenance_logs_desc()}>
		<RefreshButton scope="settings" />
	</ListHeader>
	<Card.Content>
		{#if logs === null}
			<FormError message={m.maintenance_logs_unavailable()} />
		{:else}
			<Table.Root aria-label={m.maintenance_logs_title()}>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.maintenance_col_kind()}</Table.Head>
						<Table.Head class="text-right">{m.maintenance_col_size()}</Table.Head>
						<Table.Head class="hidden md:table-cell">{m.maintenance_col_limit()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.sites_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each LOG_KINDS as kind (kind)}
						<Table.Row data-testid="log-row" data-kind={kind}>
							<Table.Cell class="max-sm:max-w-40 max-sm:whitespace-normal">
								{logLabels[kind]()}
								<div class="text-xs text-muted-foreground md:hidden">{logLimitText(kind)}</div>
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								{formatBytes(logBytes(kind))}
							</Table.Cell>
							<Table.Cell class="hidden md:table-cell">{logLimitText(kind)}</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<ConfirmForm
									action="?tab=maintenance&/clearLogs"
									fields={{ target: kind }}
									label={m.maintenance_log_clear()}
									title={m.maintenance_log_clear_title({ kind: logLabels[kind]() })}
									description={m.maintenance_log_clear_desc({ size: formatBytes(logBytes(kind)) })}
									confirmLabel={m.maintenance_log_clear_confirm()}
									onresult={reportLogClear}
								/>
							</Table.Cell>
						</Table.Row>
					{/each}
					{#if restores}
						<Table.Row data-testid="restores-row" data-count={restores.count}>
							<Table.Cell class="max-sm:max-w-40 max-sm:whitespace-normal">
								{m.maintenance_restores()}
								<div class="text-xs text-muted-foreground md:hidden">
									{m.maintenance_restores_limit({ count: restores.count })}
								</div>
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								{formatBytes(restores.bytes)}
							</Table.Cell>
							<Table.Cell class="hidden md:table-cell">
								{m.maintenance_restores_limit({ count: restores.count })}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								{#if restores.count > 0}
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
										onresult={(r: ActionOutcome) => {
											if (r.type === 'success' && r.data?.ok)
												toast.success(
													m.maintenance_restores_cleared({ count: Number(r.data.deleted ?? 0) })
												);
											else if (r.type === 'success' && typeof r.data?.error === 'string')
												toast.error(r.data.error);
										}}
									/>
								{/if}
							</Table.Cell>
						</Table.Row>
					{/if}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>
