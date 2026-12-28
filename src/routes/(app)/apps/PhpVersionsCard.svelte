<script lang="ts">
	// Every PHP version the panel offers: what is installed, what uses it, how long it gets fixes.
	import CodeIcon from '@lucide/svelte/icons/code';
	import { Button } from '#lib/components/ui/button/index.js';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { act } from '#lib/action-url.js';
	import { formatDate } from '#lib/format.js';
	import { mayChange } from '#lib/may-change.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PhpVersionView } from '#lib/server/apps/php-runtimes.js';

	let { php, onjob }: { php: readonly PhpVersionView[]; onjob: (jobId: string) => void } = $props();

	let asked = $state<{ version: string; remove: boolean } | null>(null);
</script>

{#snippet versionCell(v: PhpVersionView)}
	<span class="flex flex-wrap items-center gap-2">
		<span class="font-mono">{v.release ?? v.version}</span>
		{#if v.release}<StatusBadge tone="ok" text={m.apps_php_installed()} />{/if}
		{#if !v.supported}<StatusBadge tone="warn" text={m.apps_php_ended()} />{/if}
	</span>
{/snippet}

<SectionCard title={m.apps_php_title()} description={m.apps_php_desc()}>
	{#snippet tools()}
		<RefreshButton scope="apps" />
	{/snippet}
	<RecordTable
		label={m.apps_php_title()}
		testid="php-table"
		items={php}
		empty={{
			icon: CodeIcon,
			title: m.apps_php_empty_title(),
			description: m.apps_php_empty_desc()
		}}
		rowKey={(v: PhpVersionView) => v.version}
		row={(v: PhpVersionView) => ({ 'data-testid': 'php-row', 'data-version': v.version })}
		columns={[
			{ label: m.apps_runtime_col_version(), cell: versionCell },
			{
				label: m.apps_runtime_col_used(),
				text: (v: PhpVersionView) => m.apps_runtime_used({ count: v.usedBy })
			},
			{
				label: m.apps_php_col_until(),
				hideBelow: 'sm',
				text: (v: PhpVersionView) => formatDate(v.until)
			}
		]}
	>
		{#snippet actions(v: PhpVersionView)}
			{#if v.release}
				<DangerIconButton
					label={m.apps_php_remove_label({ version: v.version })}
					disabled={v.usedBy > 0}
					reason={m.apps_runtime_in_use({ count: v.usedBy })}
					onclick={() => (asked = { version: v.version, remove: true })}
				/>
			{:else if mayChange()}
				<Button
					type="button"
					variant="secondary"
					class="tap"
					aria-label={m.apps_php_install_label({ version: v.version })}
					onclick={() => (asked = { version: v.version, remove: false })}
				>
					{m.apps_php_install()}
				</Button>
			{/if}
		{/snippet}
	</RecordTable>
	<Muted>{m.apps_php_note()}</Muted>
</SectionCard>

{#if asked}
	{@const { version, remove } = asked}
	<FormDialog
		bind:open={
			() => asked !== null,
			(v) => {
				if (!v) asked = null;
			}
		}
		danger={remove}
		title={remove ? m.apps_php_remove_title({ version }) : m.apps_php_install_title({ version })}
		description={remove ? m.apps_php_remove_desc() : m.apps_php_install_desc()}
		action={act(remove ? 'phpRemove' : 'phpInstall')}
		fields={{ version }}
		submitLabel={remove ? m.apps_runtime_remove_submit() : m.apps_runtime_install_submit()}
		{onjob}
	/>
{/if}
