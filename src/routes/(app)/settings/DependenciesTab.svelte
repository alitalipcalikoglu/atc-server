<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		dependencyLabel,
		dependencyRoles,
		dependencySourceLabels,
		dependencyStateLabels,
		dependencyStateTones
	} from '#lib/deps-labels.js';
	import type { DependencyView } from '#lib/deps.js';
	import { isSystemPackage } from '#lib/deps.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { DependenciesData } from '#lib/server/deps.js';
	import type { ActionOutcome } from '#lib/services.js';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import PackageSearchIcon from '@lucide/svelte/icons/package-search';
	import RecordTable from '#lib/components/app/RecordTable.svelte';

	let { data }: { data: DependenciesData } = $props();

	let checking = $state(false);
	// a job still running when the page loads (the user navigated away) is followed again
	let jobId = $state<string | null>(untrack(() => data.jobId));
	let jobTitle = $state(m.deps_job_title());

	const none = m.apps_value_none;
	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
	const unitHref = (unit: string) =>
		href(`/services/${encodeURIComponent(unit.endsWith('.service') ? unit : `${unit}.service`)}`);
	const updates = $derived(
		data.items.filter((d) => d.candidate && d.candidate !== d.version).length
	);

	function onUpgrade(d: DependencyView, r: ActionOutcome): void {
		const out =
			r.type === 'success'
				? (r.data as { ok?: boolean; error?: string; jobId?: string } | undefined)
				: undefined;
		if (out?.ok && out.jobId) {
			jobTitle = m.deps_job_title_for({ name: dependencyLabel(d.id) });
			jobId = out.jobId;
		} else if (out?.error) toast.error(out.error);
	}

	type Dependency = DependenciesData['items'][number];
</script>

{#snippet dependencyCell(d: Dependency)}
	{@const newer = d.installed && d.candidate !== null && d.candidate !== d.version}
	<RowTitle name={dependencyLabel(d.id)} href={d.unit ? unitHref(d.unit) : undefined}>
		<span data-testid="dependency-state">
			<StatusBadge tone={dependencyStateTones[d.state]} text={dependencyStateLabels[d.state]()} />
		</span>
		{#if newer}
			<StatusBadge tone="warn" text={m.deps_update_available()} />
		{/if}
	</RowTitle>
	<span class="text-sm text-muted-foreground">{dependencyRoles[d.id]()}</span>
	<span class="font-mono text-sm break-all sm:hidden">
		{d.version ?? none()}
		{#if newer}<span class="font-sans text-muted-foreground">
				→ {d.candidate}
			</span>{/if}
	</span>
{/snippet}

{#snippet sourceCell(d: Dependency)}
	{dependencySourceLabels[d.source]()}
	{#if d.package}<code class="text-muted-foreground">{d.package}</code>{/if}
{/snippet}

{#snippet list(label: string, items: DependenciesData['items'])}
	<RecordTable
		{label}
		testid="dependencies"
		{items}
		rowKey={(d: Dependency) => d.id}
		row={(d: Dependency) => ({
			'data-testid': 'dependency-row',
			'data-id': d.id,
			'data-state': d.state
		})}
		columns={[
			{ label: m.deps_col_dependency(), main: true, wrap: true, cell: dependencyCell },
			{
				label: m.deps_col_version(),
				hideBelow: 'sm',
				mono: true,
				text: (d: Dependency) => d.version ?? none()
			},
			{
				label: m.deps_col_latest(),
				hideBelow: 'sm',
				mono: true,
				text: (d: Dependency) => d.candidate ?? none()
			},
			{ label: m.deps_col_source(), hideBelow: 'md', cell: sourceCell }
		]}
	>
		{#snippet actions(d: Dependency)}
			{@const newer = d.installed && d.candidate !== null && d.candidate !== d.version}
			{#if d.updatable && jobId === null}
				<ConfirmForm
					action="?tab=dependencies&/depsUpgrade"
					fields={{ id: d.id }}
					label={m.deps_upgrade()}
					title={m.deps_upgrade_title({ name: dependencyLabel(d.id) })}
					description={d.source === 'apt'
						? m.deps_upgrade_desc_apt({
								pkg: d.package ?? d.id,
								from: d.version ?? '',
								to: d.candidate ?? ''
							})
						: m.deps_upgrade_desc_release({ name: dependencyLabel(d.id), to: d.candidate ?? '' })}
					confirmLabel={m.deps_upgrade_submit()}
					onresult={(r: ActionOutcome) => onUpgrade(d, r)}
				/>
			{:else if d.source === 'panel' && newer}
				<Button href="?tab=updates" variant="secondary" class="tap">
					{m.deps_open_updates()}
				</Button>
			{/if}
		{/snippet}
	</RecordTable>
{/snippet}

<Card.Root>
	<ListHeader title={m.deps_title()} description={m.deps_desc()}>
		<form
			method="POST"
			action="?tab=dependencies&/depsCheck"
			use:enhance={() => {
				checking = true;
				return async ({ result, update }) => {
					checking = false;
					const out =
						result.type === 'success'
							? (result.data as { ok?: boolean; error?: string } | undefined)
							: undefined;
					if (out?.ok) toast.success(m.deps_checked());
					else if (out?.error) toast.error(out.error);
					await update({ reset: false });
				};
			}}
		>
			<HeaderIconButton
				type="submit"
				label={m.deps_check()}
				icon={PackageSearchIcon}
				loading={checking}
			/>
		</form>
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		{@render list(
			m.deps_title(),
			data.items.filter((d) => !isSystemPackage(d.id))
		)}
		<p class="text-sm text-muted-foreground">
			{updates > 0 ? m.deps_summary_updates({ count: updates }) : m.deps_summary_current()}
			{m.deps_checked_at({ time: formatDateTime(data.checkedAt) })}
		</p>
		<p class="text-sm text-muted-foreground">{m.deps_panel_note()}</p>
	</Card.Content>
</Card.Root>

<Card.Root data-testid="system-packages">
	<ListHeader title={m.deps_system_title()} description={m.deps_system_desc()} />
	<Card.Content>
		{@render list(
			m.deps_system_title(),
			data.items.filter((d) => isSystemPackage(d.id))
		)}
	</Card.Content>
</Card.Root>

<JobDialog bind:jobId title={jobTitle} />
