<script lang="ts">
	import { page } from '$app/state';
	import PackageIcon from '@lucide/svelte/icons/package';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { actionUrl } from '#lib/action-url.js';
	import { formatDateTime } from '#lib/format.js';
	import { formatVersion } from '#lib/updates.js';
	import type { UpdatesData } from '#lib/server/update-view.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ActionOutcome } from '#lib/services.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import { toast } from 'svelte-sonner';

	let {
		data,
		onrun
	}: {
		data: UpdatesData;
		/** A switch was started: the page opens the progress dialog for it. */
		onrun: (id: string) => void;
	} = $props();

	type Row = { path: string; version: string; installedAt: string };
	const releases = $derived(data.releases);
	const busy = $derived(data.last?.status === 'running');

	let open = $state(false);
	let target = $state<Row | null>(null);

	function ask(row: Row): void {
		target = row;
		open = true;
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.selfupdate_releases_title()}</h2></Card.Title>
		<Card.Description>{m.selfupdate_releases_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if releases && releases.items.length > 0}
			<Table.Root>
				<Table.Caption class="sr-only">{m.selfupdate_releases_title()}</Table.Caption>
				<Table.Header>
					<Table.Row>
						<Table.Head>{m.selfupdate_col_version()}</Table.Head>
						<Table.Head class="hidden sm:table-cell">{m.selfupdate_col_installed()}</Table.Head>
						<Table.Head><span class="sr-only">{m.selfupdate_col_actions()}</span></Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each releases.items as row (row.path)}
						{@const active = row.path === releases.current}
						<Table.Row data-testid="release-row">
							<Table.Cell>
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-medium">{formatVersion(row.version)}</span>
									{#if active}<StatusBadge tone="ok" text={m.selfupdate_active()} />{/if}
								</div>
								<div class="text-sm text-muted-foreground sm:hidden">
									{formatDateTime(row.installedAt)}
								</div>
							</Table.Cell>
							<Table.Cell class="hidden sm:table-cell">
								{formatDateTime(row.installedAt)}
							</Table.Cell>
							<Table.Cell class="text-right whitespace-nowrap">
								{#if !active}
									<div class="inline-flex items-center gap-2">
										<Button
											variant="secondary"
											class="tap"
											disabled={busy}
											onclick={() => ask(row)}
										>
											{m.selfupdate_switch()}
										</Button>
										<ConfirmForm
											action={actionUrl(page.url.search, 'updateRemoveRelease')}
											fields={{ path: row.path }}
											iconComponent={Trash2Icon}
											label={m.selfupdate_release_remove_label({
												version: formatVersion(row.version)
											})}
											title={m.selfupdate_release_remove_title({
												version: formatVersion(row.version)
											})}
											description={m.selfupdate_release_remove_desc()}
											confirmLabel={m.selfupdate_release_remove_confirm()}
											onresult={(r: ActionOutcome) => {
												if (r.type === 'success' && r.data?.ok)
													toast.success(
														m.selfupdate_release_removed({ version: formatVersion(row.version) })
													);
												else if (r.type === 'success' && typeof r.data?.error === 'string')
													toast.error(r.data.error);
											}}
										/>
									</div>
								{/if}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		{:else}
			<EmptyState
				icon={PackageIcon}
				title={m.selfupdate_releases_empty_title()}
				description={m.selfupdate_releases_empty_desc()}
			/>
		{/if}
	</Card.Content>
</Card.Root>

<FormDialog
	bind:open
	danger
	title={m.selfupdate_switch_title({ version: formatVersion(target?.version ?? '') })}
	description={m.selfupdate_switch_desc()}
	action={actionUrl(page.url.search, 'updateSwitch')}
	fields={{ path: target?.path ?? '' }}
	submitLabel={m.selfupdate_switch_submit()}
	onsuccess={(d: Record<string, unknown>) => {
		if (typeof d.updateId === 'string') onrun(d.updateId);
	}}
/>
