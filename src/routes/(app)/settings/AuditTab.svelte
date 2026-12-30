<script lang="ts">
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	// Settings › Audit log: every change made through the panel (who, when, what, from where),
	// filtered through the URL so a view can be shared, a page at a time, and as CSV.
	import DownloadIcon from '@lucide/svelte/icons/download';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import ScrollTextIcon from '@lucide/svelte/icons/scroll-text';
	import { Button } from '#lib/components/ui/button/index.js';
	import ListPagination from '#lib/components/app/ListPagination.svelte';
	import type { AuditExportView } from '#lib/audit-export.js';
	import AuditExportRow from './AuditExportRow.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import {
		AUDIT_AREA_IDS,
		auditAreaLabels,
		type AuditArea,
		type AuditResult,
		type AuditRow
	} from '#lib/audit.js';
	import { formatDateTimeSeconds } from '#lib/format.js';
	import { href as localHref } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';

	type Filter = {
		area?: AuditArea;
		actor?: string;
		result?: AuditResult;
		q?: string;
		from?: string;
		to?: string;
	};
	let {
		audit
	}: {
		audit: {
			rows: AuditRow[];
			total: number;
			page: number;
			pages: number;
			actors: string[];
			filter: Filter;
			sending: AuditExportView | null;
			/** Lines the database refused: they wait in memory. */
			unwritten: number;
		};
	} = $props();

	let shown = $state<AuditRow | null>(null);

	const query = (extra: Record<string, string> = {}): string => {
		const pairs: Record<string, string> = { tab: 'audit' };
		for (const [k, v] of Object.entries(audit.filter)) if (v) pairs[k] = String(v);
		return new URLSearchParams({ ...pairs, ...extra }).toString();
	};
	const pageHref = (page: number) => localHref(`/settings?${query({ page: String(page) })}`);
	const exportHref = $derived(localHref(`/api/audit/export?${query()}`));
	const filtered = $derived(Object.values(audit.filter).some(Boolean));

	const areaOptions = $derived([
		{ value: '', label: m.audit_all_areas() },
		...AUDIT_AREA_IDS.map((a) => ({ value: a, label: auditAreaLabels[a]() }))
	]);
	const actorOptions = $derived([
		{ value: '', label: m.audit_all_actors() },
		...audit.actors.map((a) => ({ value: a, label: a }))
	]);
	const resultOptions = [
		{ value: '', label: m.audit_all_results() },
		{ value: 'ok', label: m.audit_result_ok() },
		{ value: 'failed', label: m.audit_result_failed() }
	];
	const facts = (r: AuditRow) => [
		{ label: m.audit_col_time(), value: formatDateTimeSeconds(r.at) },
		{ label: m.audit_col_actor(), value: r.actor },
		{ label: m.audit_col_area(), value: auditAreaLabels[r.area]() },
		{ label: m.audit_col_action(), value: r.action, mono: true },
		{ label: m.audit_col_target(), value: r.target ?? m.docker_value_none(), mono: true },
		{ label: m.audit_col_ip(), value: r.ip ?? m.docker_value_none(), mono: true }
	];
	const pretty = (detail: string): string => {
		try {
			return JSON.stringify(JSON.parse(detail), null, 2);
		} catch {
			return detail;
		}
	};
</script>

{#snippet whenCell(r: AuditRow)}
	<span class="whitespace-nowrap">{formatDateTimeSeconds(r.at)}</span>
{/snippet}
{#snippet actionCell(r: AuditRow)}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<StatusBadge tone="info" icon={false} text={auditAreaLabels[r.area]()} />
		<code class="text-sm wrap-anywhere">{r.action}</code>
		{#if r.failed}
			<StatusBadge tone="err" text={m.audit_result_failed()} />
		{/if}
	</div>
	<!-- the columns a phone leaves out, under the action -->
	<span class="text-sm wrap-anywhere text-muted-foreground md:hidden">
		{formatDateTimeSeconds(r.at)} · {r.actor}{r.target ? ` · ${r.target}` : ''}
	</span>
{/snippet}
{#snippet targetCell(r: AuditRow)}
	<span class="line-clamp-2 wrap-anywhere" title={r.target ?? undefined}>
		{r.target ?? m.docker_value_none()}
	</span>
{/snippet}
{#snippet ipCell(r: AuditRow)}
	<span class="font-mono text-sm">{r.ip ?? m.docker_value_none()}</span>
{/snippet}

{#if audit.unwritten}
	<Notice tone="warn" title={m.audit_unwritten_title()} testid="audit-unwritten">
		{m.audit_unwritten_desc({ lines: audit.unwritten })}
	</Notice>
{/if}
<SectionCard title={m.audit_title()} description={m.audit_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="settings" />
		<HeaderIconButton
			label={m.audit_export()}
			icon={DownloadIcon}
			href={exportHref}
			testid="audit-export"
		/>
	{/snippet}
	<AuditExportRow sending={audit.sending} />
	<form
		method="GET"
		class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
		data-testid="audit-filter"
		data-sveltekit-noscroll
	>
		<input type="hidden" name="tab" value="audit" />
		<SelectField
			id="audit-area"
			name="area"
			label={m.audit_area()}
			options={areaOptions}
			value={audit.filter.area ?? ''}
		/>
		<SelectField
			id="audit-actor"
			name="actor"
			label={m.audit_actor()}
			options={actorOptions}
			value={audit.filter.actor ?? ''}
		/>
		<SelectField
			id="audit-result"
			name="result"
			label={m.audit_result()}
			options={resultOptions}
			value={audit.filter.result ?? ''}
		/>
		<TextField
			id="audit-q"
			name="q"
			label={m.audit_search()}
			help={m.audit_search_help()}
			value={audit.filter.q ?? ''}
			maxlength={100}
		/>
		<TextField
			id="audit-from"
			name="from"
			type="date"
			label={m.audit_from()}
			value={audit.filter.from ?? ''}
		/>
		<TextField
			id="audit-to"
			name="to"
			type="date"
			label={m.audit_to()}
			value={audit.filter.to ?? ''}
		/>
		<div class="flex flex-wrap items-end gap-2 lg:col-span-2">
			<Button type="submit" variant="secondary" class="tap">{m.audit_apply()}</Button>
			{#if filtered}
				<Button variant="ghost" class="tap" href={localHref('/settings?tab=audit')}>
					{m.audit_clear()}
				</Button>
			{/if}
		</div>
	</form>
	<RecordTable
		label={m.audit_title()}
		items={audit.rows}
		pageSize={Infinity}
		empty={{
			icon: ScrollTextIcon,
			title: filtered ? m.audit_empty_filtered_title() : m.audit_empty_title(),
			description: filtered ? m.audit_empty_filtered_desc() : m.audit_empty_desc()
		}}
		rowKey={(r: AuditRow) => r.id}
		row={(r: AuditRow) => ({ 'data-testid': 'audit-row', 'data-action': r.action })}
		columns={[
			{ label: m.audit_col_time(), hideBelow: 'md', cell: whenCell },
			{ label: m.audit_col_actor(), hideBelow: 'md', text: (r: AuditRow) => r.actor },
			{ label: m.audit_col_action(), main: true, wrap: true, cell: actionCell },
			{ label: m.audit_col_target(), hideBelow: 'md', cell: targetCell },
			{ label: m.audit_col_ip(), hideBelow: 'lg', cell: ipCell }
		]}
	>
		{#snippet actions(r: AuditRow)}
			<RowIconButton
				label={m.audit_detail({ action: r.action })}
				icon={FileTextIcon}
				onclick={() => (shown = r)}
			/>
		{/snippet}
	</RecordTable>
	<ListPagination page={audit.page} pages={audit.pages} total={audit.total} href={pageHref} />
</SectionCard>

<ViewDialog
	bind:open={() => shown !== null, (open) => !open && (shown = null)}
	title={m.audit_detail_title()}
	description={shown ? `${shown.action} · ${formatDateTimeSeconds(shown.at)}` : undefined}
	testid="audit-detail"
>
	{#if shown}
		<KeyValue items={facts(shown)} />
	{/if}
	{#if shown?.detail}
		<pre class="max-h-[60vh] overflow-auto rounded-md border bg-muted p-3 text-sm">{pretty(
				shown.detail
			)}</pre>
	{/if}
</ViewDialog>
