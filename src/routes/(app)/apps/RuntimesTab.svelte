<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import CpuIcon from '@lucide/svelte/icons/cpu';
	import { Button } from '#lib/components/ui/button/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import SearchField from '#lib/components/app/SearchField.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { matchesQuery } from '#lib/filter.js';
	import * as m from '#lib/paraglide/messages.js';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';

	type Runtime = { version: string; path: string; usedBy: number };
	type Found = { version: string; lts: string | null; installed: boolean };

	let { runtimes, onjob }: { runtimes: readonly Runtime[]; onjob: (jobId: string) => void } =
		$props();

	let query = $state('');
	const visible = $derived(runtimes.filter((r) => matchesQuery(query, r.version, r.path)));
	let range = $state('');
	let finding = $state(false);
	let error = $state<string | null>(null);
	let fieldErrors = $state<Record<string, string>>({});
	let found = $state<Found | null>(null);
	let installing = $state(false);
	let removing = $state<Runtime | null>(null);

	const act = (name: string): string => actionUrl(page.url.search, name);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.apps_runtime_install_title()}</h2></Card.Title>
		<Card.Description>{m.apps_runtime_install_desc()}</Card.Description>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
		<form
			method="POST"
			action={act('resolve')}
			class="flex min-w-0 flex-col gap-4"
			use:enhance={() => {
				finding = true;
				error = null;
				fieldErrors = {};
				found = null;
				return ({ result }) => {
					finding = false;
					const data = result.type === 'success' ? result.data : undefined;
					if (data?.ok) {
						found = {
							version: String(data.version),
							lts: typeof data.lts === 'string' ? data.lts : null,
							installed: data.installed === true
						};
					} else if (data) {
						error = typeof data.error === 'string' ? data.error : m.apps_error_invalid();
						fieldErrors = (data.fieldErrors as Record<string, string> | undefined) ?? {};
					}
				};
			}}
		>
			<FormError message={error ?? undefined} />
			<TextField
				id="apps-runtime-range"
				name="range"
				label={m.apps_runtime_range()}
				help={m.apps_runtime_range_help()}
				error={fieldErrors.range}
				bind:value={range}
				required
			/>
			<div>
				<LoadingButton type="submit" variant="secondary" class="tap" loading={finding}>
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
					{#if found.lts}
						<span class="text-muted-foreground">{m.apps_runtime_lts({ version: found.lts })}</span>
					{/if}
				</p>
				{#if !found.installed}
					<Button type="button" class="tap" onclick={() => (installing = true)}>
						{m.apps_runtime_install({ version: found.version })}
					</Button>
				{/if}
			</div>
		{/if}
		<p class="text-sm text-muted-foreground">{m.apps_runtime_lts_hint()}</p>
	</Card.Content>
</Card.Root>

<Card.Root>
	<ListHeader title={m.apps_runtime_list_title()} description={m.apps_runtime_list_desc()}>
		{#if runtimes.length > 0}
			<SearchField id="runtime-filter" label={m.apps_runtime_filter_label()} bind:value={query} />
		{/if}
		<RefreshButton scope="apps" />
	</ListHeader>
	<Card.Content>
		{#if runtimes.length === 0}
			<EmptyState
				icon={CpuIcon}
				title={m.apps_runtime_empty_title()}
				description={m.apps_runtime_empty_desc()}
			/>
		{:else if visible.length === 0}
			<EmptyState title={m.filter_empty_title()} description={m.filter_empty_desc()} />
		{:else}
			<Table.Root aria-label={m.apps_runtime_table()} data-testid="runtimes-table">
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.apps_runtime_col_version()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.apps_runtime_col_path()}</Table.Head>
						<Table.Head>{m.apps_runtime_col_used()}</Table.Head>
						<Table.Head class="text-right">
							<span class="sr-only">{m.apps_col_actions()}</span>
						</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each visible as r (r.version)}
						<Table.Row data-testid="runtime-row" data-version={r.version}>
							<Table.Cell class="font-mono whitespace-nowrap">{r.version}</Table.Cell>
							<Table.Cell class="hidden font-mono text-sm break-all sm:table-cell">
								{r.path}
							</Table.Cell>
							<Table.Cell class="whitespace-nowrap">
								{m.apps_runtime_used({ count: r.usedBy })}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								<DangerIconButton
									label={m.apps_runtime_remove_label({ version: r.version })}
									disabled={r.usedBy > 0}
									reason={m.apps_runtime_in_use({ count: r.usedBy })}
									onclick={() => (removing = r)}
								/>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{/if}
	</Card.Content>
</Card.Root>

{#if found}
	{@const version = found.version}
	<FormDialog
		bind:open={installing}
		title={m.apps_runtime_install_confirm_title({ version })}
		description={m.apps_runtime_install_confirm_desc()}
		action={act('install')}
		fields={{ version }}
		submitLabel={m.apps_runtime_install_submit()}
		onsuccess={(data: Record<string, unknown>) => {
			found = null;
			onjob(String(data.jobId));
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
