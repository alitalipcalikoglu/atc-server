<script lang="ts">
	import { addressQuery } from '#lib/address-query.js';
	import NodeLtsNote from '#lib/components/apps/NodeLtsNote.svelte';
	import { enhance } from '$app/forms';
	import { toast } from '#lib/toast.js';
	import CpuIcon from '@lucide/svelte/icons/cpu';
	import { Button } from '#lib/components/ui/button/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { act } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { FormSubmit } from '#lib/form-submit.svelte.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';
	import PhpVersionsCard from './PhpVersionsCard.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	type Runtime = { version: string; path: string; usedBy: number; newer: string | null };
	type Found = { version: string; lts: string | null; installed: boolean };

	let {
		runtimes,
		php,
		onjob
	}: {
		runtimes: readonly Runtime[];
		php: readonly PhpVersionView[];
		onjob: (jobId: string) => void;
	} = $props();

	let query = $state(addressQuery());
	let range = $state('');
	const search = new FormSubmit({
		refresh: 'never',
		onstart: () => (found = null),
		onok: (data) => {
			found = {
				version: String(data.version),
				lts: typeof data.lts === 'string' ? data.lts : null,
				installed: data.installed === true
			};
		}
	});
	let found = $state<Found | null>(null);
	let installing = $state(false);
	let removing = $state<Runtime | null>(null);
</script>

<SectionCard
	title={m.apps_runtime_install_title()}
	description={m.apps_runtime_install_desc()}
	layout="stack"
>
	<form
		method="POST"
		action={act('resolve')}
		class="flex min-w-0 flex-col gap-4"
		use:enhance={search.enhance}
	>
		<FormError message={search.error ?? undefined} />
		<TextField
			id="apps-runtime-range"
			name="range"
			label={m.apps_runtime_range()}
			help={m.apps_runtime_range_help()}
			error={search.fieldErrors.range}
			bind:value={range}
			required
		/>
		<div>
			<LoadingButton type="submit" variant="secondary" class="tap" loading={search.busy}>
				{m.apps_runtime_find()}
			</LoadingButton>
		</div>
	</form>
	{#if found}
		<div class="flex min-w-0 flex-wrap items-center gap-3" data-testid="runtime-found">
			<p class="min-w-0 text-sm break-words">
				{found.installed
					? m.apps_runtime_found_installed({ version: found.version })
					: m.apps_runtime_found({ version: found.version })}
			</p>
			<NodeLtsNote version={found.version} lts={found.lts !== null} />
			{#if !found.installed}
				<Button type="button" class="tap" onclick={() => (installing = true)}>
					{m.apps_runtime_install({ version: found.version })}
				</Button>
			{/if}
		</div>
	{/if}
	<Muted>{m.apps_runtime_lts_hint()}</Muted>
</SectionCard>

<SectionCard title={m.apps_runtime_list_title()} description={m.apps_runtime_list_desc()}>
	{#snippet tools()}
		<SearchField
			count={runtimes.length}
			id="runtime-filter"
			label={m.apps_runtime_filter_label()}
			bind:value={query}
		/>
		<RefreshButton scope="apps" />
	{/snippet}

	<RecordTable
		label={m.apps_runtime_table()}
		testid="runtimes-table"
		items={runtimes}
		empty={{
			icon: CpuIcon,
			title: m.apps_runtime_empty_title(),
			description: m.apps_runtime_empty_desc()
		}}
		{query}
		match={(r: Runtime) => [r.version, r.path]}
		rowKey={(r: Runtime) => r.version}
		row={(r: Runtime) => ({ 'data-testid': 'runtime-row', 'data-version': r.version })}
		columns={[
			{ label: m.apps_runtime_col_version(), mono: true, text: (r: Runtime) => r.version },
			{
				label: m.apps_runtime_col_path(),
				hideBelow: 'sm',
				mono: true,
				text: (r: Runtime) => r.path
			},
			{
				label: m.apps_runtime_col_used(),
				text: (r: Runtime) => m.apps_runtime_used({ count: r.usedBy })
			},
			{
				label: m.apps_runtime_col_newer(),
				hideBelow: 'sm',
				text: (r: Runtime) =>
					r.newer ? m.apps_runtime_newer({ version: r.newer }) : m.apps_runtime_newest()
			}
		]}
	>
		{#snippet actions(r: Runtime)}
			<DangerIconButton
				label={m.apps_runtime_remove_label({ version: r.version })}
				disabled={r.usedBy > 0}
				reason={m.apps_runtime_in_use({ count: r.usedBy })}
				onclick={() => (removing = r)}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>

<PhpVersionsCard {php} {onjob} />

{#if found}
	{@const version = found.version}
	<FormDialog
		bind:open={installing}
		title={m.apps_runtime_install_confirm_title({ version })}
		description={m.apps_runtime_install_confirm_desc()}
		action={act('install')}
		fields={{ version }}
		submitLabel={m.apps_runtime_install_submit()}
		onjob={(id: string) => {
			found = null;
			onjob(id);
		}}
	/>
{/if}
{#if removing}
	{@const r = removing}
	<FormDialog
		bind:open={
			() => removing !== null,
			(v) => {
				if (!v) removing = null;
			}
		}
		danger
		title={m.apps_runtime_remove_title({ version: r.version })}
		description={m.apps_runtime_remove_desc({ path: r.path })}
		action={act('remove')}
		fields={{ version: r.version }}
		submitLabel={m.apps_runtime_remove_submit()}
		onsuccess={() => toast.success(m.apps_runtime_remove_done({ version: r.version }))}
	/>
{/if}
