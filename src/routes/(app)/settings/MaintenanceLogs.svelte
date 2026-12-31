<script lang="ts">
	// The log files, the finished restores and what restic keeps: how much disk, and a way to clear it.
	import { sizeLabel } from '#lib/size-label.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import { LOG_KINDS, type LogKind } from '#lib/maintenance.js';
	import { formatBytes } from '#lib/format.js';
	import { clearedText } from '#lib/log-clear.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogUsage } from '#lib/server/panel/log-maintenance.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Notice from '#lib/components/app/Notice.svelte';

	let {
		values,
		logs,
		restores,
		cacheBytes = null
	}: {
		/** The saved limits, keyed by setting field. */
		values: Record<string, number>;
		/** Disk use of the log files; null when the agent could not tell. */
		logs: LogUsage | null;
		/** Finished backup restores still on disk; null when the agent could not tell. */
		restores: { count: number; bytes: number; files: number } | null;
		/** What restic keeps of the repositories on the system disk; null when nobody could tell. */
		cacheBytes?: number | null;
	} = $props();

	const logLabels: Record<LogKind, () => string> = {
		apps: m.maintenance_log_apps,
		docker: m.maintenance_log_docker,
		journal: m.maintenance_log_journal
	};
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
</script>

{#snippet logKind(l: LogEntry)}
	{l.label}
	<div class="text-xs text-muted-foreground md:hidden">{l.limit}</div>
{/snippet}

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
