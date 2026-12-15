<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { toast } from 'svelte-sonner';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import LoadingButton from '#lib/components/app/LoadingButton.svelte';
	import RowTitle from '#lib/components/app/RowTitle.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import {
		dependencyLabels,
		dependencyRoles,
		dependencySourceLabels,
		dependencyStateLabels,
		dependencyStateTones
	} from '#lib/deps-labels.js';
	import type { DependencyView } from '#lib/deps.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { ResolvablePath } from '#lib/paths.js';
	import type { DependenciesData } from '#lib/server/deps.js';
	import type { ActionOutcome } from '#lib/services.js';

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
			jobTitle = m.deps_job_title_for({ name: dependencyLabels[d.id]() });
			jobId = out.jobId;
		} else if (out?.error) toast.error(out.error);
	}
</script>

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
			<LoadingButton type="submit" variant="secondary" class="tap" loading={checking}>
				{#if !checking}<RefreshCwIcon />{/if}
				{checking ? m.deps_checking() : m.deps_check()}
			</LoadingButton>
		</form>
	</ListHeader>
	<Card.Content class="flex flex-col gap-4">
		<Table.Root aria-label={m.deps_title()} data-testid="dependencies">
			<Table.Header>
				<Table.Row>
					<Table.Head>{m.deps_col_dependency()}</Table.Head>
					<Table.Head class="max-sm:hidden">{m.deps_col_version()}</Table.Head>
					<Table.Head class="max-sm:hidden">{m.deps_col_latest()}</Table.Head>
					<Table.Head class="max-md:hidden">{m.deps_col_source()}</Table.Head>
					<Table.Head class="text-right">
						<span class="sr-only">{m.apps_col_actions()}</span>
					</Table.Head>
				</Table.Row>
			</Table.Header>
			<Table.Body>
				{#each data.items as d (d.id)}
					{@const newer = d.installed && d.candidate !== null && d.candidate !== d.version}
					<Table.Row data-testid="dependency-row" data-id={d.id} data-state={d.state}>
						<Table.Cell class="w-full max-w-0 min-w-0 pr-4 whitespace-normal">
							<div class="flex min-w-0 flex-col gap-1.5">
								<RowTitle
									name={dependencyLabels[d.id]()}
									href={d.unit ? unitHref(d.unit) : undefined}
								>
									<span data-testid="dependency-state">
										<StatusBadge
											tone={dependencyStateTones[d.state]}
											text={dependencyStateLabels[d.state]()}
										/>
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
							</div>
						</Table.Cell>
						<Table.Cell class="font-mono text-sm whitespace-nowrap max-sm:hidden">
							{d.version ?? none()}
						</Table.Cell>
						<Table.Cell class="font-mono text-sm whitespace-nowrap max-sm:hidden">
							{d.candidate ?? none()}
						</Table.Cell>
						<Table.Cell class="text-sm whitespace-nowrap max-md:hidden">
							{dependencySourceLabels[d.source]()}
							{#if d.package}<code class="text-muted-foreground">{d.package}</code>{/if}
						</Table.Cell>
						<Table.Cell class="text-right whitespace-nowrap">
							{#if d.updatable && jobId === null}
								<ConfirmForm
									action="?tab=dependencies&/depsUpgrade"
									fields={{ id: d.id }}
									label={m.deps_upgrade()}
									title={m.deps_upgrade_title({ name: dependencyLabels[d.id]() })}
									description={d.source === 'apt'
										? m.deps_upgrade_desc_apt({
												pkg: d.package ?? d.id,
												from: d.version ?? '',
												to: d.candidate ?? ''
											})
										: m.deps_upgrade_desc_release({ to: d.candidate ?? '' })}
									confirmLabel={m.deps_upgrade_submit()}
									onresult={(r: ActionOutcome) => onUpgrade(d, r)}
								/>
							{:else if d.source === 'panel' && newer}
								<Button href="?tab=updates" variant="secondary" class="tap">
									{m.deps_open_updates()}
								</Button>
							{/if}
						</Table.Cell>
					</Table.Row>
				{/each}
			</Table.Body>
		</Table.Root>
		<p class="text-sm text-muted-foreground">
			{updates > 0 ? m.deps_summary_updates({ count: updates }) : m.deps_summary_current()}
			{m.deps_checked_at({ time: formatDateTime(data.checkedAt) })}
		</p>
		<p class="text-sm text-muted-foreground">{m.deps_panel_note()}</p>
	</Card.Content>
</Card.Root>

<JobDialog bind:jobId title={jobTitle} />
