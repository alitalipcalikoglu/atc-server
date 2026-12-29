<script lang="ts">
	// The access log of a site: its latest visits, found by the answer's code or by part of the
	// address, the visitor's address or the browser. The filter is in the URL.
	import EraserIcon from '@lucide/svelte/icons/eraser';
	import FileTextIcon from '@lucide/svelte/icons/file-text';
	import ScrollTextIcon from '@lucide/svelte/icons/scroll-text';
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RowIconButton from '#lib/components/app/RowIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatBytes, formatDateTimeSeconds } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/toast.js';
	import { RowActions } from '#lib/row-actions.svelte.js';
	import { VISIT_FOUND, visitTone, type VisitRow, type VisitsView } from '#lib/visits.js';

	let {
		siteId,
		visits,
		on,
		query
	}: {
		siteId: string;
		visits: VisitsView;
		on: boolean;
		/** What follows the `?` of an address is written down too. */
		query: boolean;
	} = $props();
	const verbs = new RowActions();

	let switching = $state(false);
	let shown = $state<VisitRow | null>(null);
	const filtered = $derived(Boolean(visits.filter.status || visits.filter.q));
	const statuses = [
		{ value: '', label: m.sitelog_status_all() },
		{ value: '2', label: m.sitelog_status_2() },
		{ value: '3', label: m.sitelog_status_3() },
		{ value: '4', label: m.sitelog_status_4() },
		{ value: '5', label: m.sitelog_status_5() },
		{ value: VISIT_FOUND, label: m.sitelog_status_found() }
	];
	const took = (r: VisitRow): string => m.sitelog_ms({ ms: r.ms });
	const facts = (r: VisitRow) => [
		{ label: m.sitelog_col_time(), value: formatDateTimeSeconds(r.at) },
		{ label: m.sitelog_col_status(), value: String(r.status) },
		{ label: m.sitelog_col_request(), value: `${r.method} ${r.uri}`, mono: true },
		{ label: m.sitelog_host(), value: r.host, mono: true },
		{ label: m.sitelog_col_ip(), value: r.ip, mono: true },
		{ label: m.sitelog_browser(), value: r.agent || m.docker_value_none() },
		{ label: m.sitelog_referer(), value: r.referer || m.docker_value_none() },
		{ label: m.sitelog_col_size(), value: formatBytes(r.size) },
		{ label: m.sitelog_col_took(), value: took(r) },
		...r.findings.map((f) => ({
			label: m.sitelog_finding({ rule: String(f.rule) }),
			value: f.text
		}))
	];
</script>

{#snippet whenCell(r: VisitRow)}
	<span class="whitespace-nowrap">{formatDateTimeSeconds(r.at)}</span>
{/snippet}
{#snippet statusCell(r: VisitRow)}
	<span class="flex flex-wrap gap-1">
		<StatusBadge tone={visitTone(r.status)} icon={false} text={String(r.status)} />
		{#if r.blocked}
			<StatusBadge tone="err" icon={false} text={m.sitelog_blocked()} />
		{:else if r.findings.length}
			<StatusBadge tone="warn" icon={false} text={m.sitelog_found()} />
		{/if}
	</span>
{/snippet}
{#snippet requestCell(r: VisitRow)}
	<code class="line-clamp-2 text-sm wrap-anywhere" title={r.uri}>{r.method} {r.uri}</code>
	<!-- the columns a phone leaves out, under the address -->
	<span class="text-sm wrap-anywhere text-muted-foreground md:hidden">
		{formatDateTimeSeconds(r.at)} · {r.ip}
	</span>
{/snippet}

<SectionCard title={m.sitelog_title()} description={m.sitelog_desc()} layout="stack">
	{#snippet tools()}
		<RefreshButton scope="site" />
		{#if on}
			<ConfirmForm
				action={act('logClear')}
				iconComponent={EraserIcon}
				label={m.sitelog_clear()}
				title={m.sitelog_clear_title()}
				description={m.sitelog_clear_desc()}
				confirmLabel={m.sitelog_clear_submit()}
				done={() => m.sitelog_cleared()}
				failed={(error: string) => toast.error(error)}
			/>
		{/if}
	{/snippet}
	<SwitchRow
		label={m.sitelog_on_label()}
		description={m.sitelog_on_desc()}
		checked={on}
		onchange={() => (switching = true)}
	/>
	{#if on}
		<SwitchRow
			label={m.sitelog_query_label()}
			description={m.sitelog_query_desc()}
			checked={query}
			disabled={verbs.busy()}
			onchange={() =>
				void verbs.run('rulesLogQuery', { on: query ? '0' : '1' }, () =>
					query ? m.sitelog_query_off() : m.sitelog_query_on()
				)}
		/>
		<form
			method="GET"
			class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
			data-testid="visits-filter"
			data-sveltekit-noscroll
		>
			<input type="hidden" name="tab" value="log" />
			<SelectField
				id="visits-status"
				name="status"
				label={m.sitelog_status()}
				options={statuses}
				value={visits.filter.status ?? ''}
			/>
			<TextField
				id="visits-q"
				name="q"
				label={m.sitelog_search()}
				help={m.sitelog_search_help()}
				value={visits.filter.q ?? ''}
				maxlength={200}
			/>
			<div class="flex flex-wrap items-start gap-2 lg:pt-6">
				<Button type="submit" variant="secondary" class="tap">{m.audit_apply()}</Button>
				{#if filtered}
					<Button variant="ghost" class="tap" href={href(`/sites/${siteId}?tab=log`)}>
						{m.audit_clear()}
					</Button>
				{/if}
			</div>
		</form>
		{#if visits.rows === null}
			<FormError message={m.sitelog_failed()} />
		{:else}
			{#if visits.cut}
				<Muted>{m.sitelog_cut()}</Muted>
			{:else if visits.full}
				<Muted>{m.sitelog_full({ count: visits.rows.length })}</Muted>
			{/if}
			<RecordTable
				label={m.sitelog_title()}
				items={visits.rows}
				empty={{
					icon: ScrollTextIcon,
					title: filtered ? m.sitelog_none_filtered() : m.sitelog_none(),
					description: filtered ? m.sitelog_none_filtered_desc() : m.sitelog_none_desc()
				}}
				rowKey={(r: VisitRow) => r.id}
				row={() => ({ 'data-testid': 'visit-row' })}
				columns={[
					{ label: m.sitelog_col_time(), hideBelow: 'md', cell: whenCell },
					{ label: m.sitelog_col_status(), cell: statusCell },
					{ label: m.sitelog_col_request(), main: true, wrap: true, cell: requestCell },
					{ label: m.sitelog_col_ip(), hideBelow: 'md', mono: true, text: (r: VisitRow) => r.ip },
					{ label: m.sitelog_col_took(), hideBelow: 'lg', right: true, text: took }
				]}
			>
				{#snippet actions(r: VisitRow)}
					<RowIconButton
						label={m.sitelog_detail()}
						icon={FileTextIcon}
						onclick={() => (shown = r)}
					/>
				{/snippet}
			</RecordTable>
		{/if}
	{/if}
</SectionCard>

<FormDialog
	bind:open={switching}
	title={on ? m.sitelog_off_title() : m.sitelog_on_title()}
	description={on ? m.sitelog_off_desc() : m.sitelog_on_desc()}
	action={act('rulesLog')}
	fields={{ on: on ? '0' : '1' }}
	submitLabel={on ? m.sitelog_off_submit() : m.sitelog_on_submit()}
	danger={on}
	onsuccess={() => {
		toast.success(on ? m.sitelog_off_done() : m.sitelog_on_done());
		switching = false;
	}}
/>

<ViewDialog
	bind:open={() => shown !== null, (open) => !open && (shown = null)}
	title={m.sitelog_detail()}
>
	{#if shown}
		<KeyValue items={facts(shown)} />
	{/if}
</ViewDialog>
