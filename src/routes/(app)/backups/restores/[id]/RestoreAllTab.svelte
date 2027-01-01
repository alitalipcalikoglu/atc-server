<script lang="ts">
	// Everything of an opened backup at once, and what a move to another server leaves to do by hand.
	import { act } from '#lib/action-url.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SaveFirst from './SaveFirst.svelte';
	import {
		blockedInWhole,
		inWhole,
		RESTORE_AFTER,
		type RestoreAfter,
		type RestoreItem
	} from '#lib/restore.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		items,
		labels,
		failed,
		onjob
	}: {
		items: RestoreItem[];
		/** Name of each kind, as on its tab. */
		labels: Record<RestoreItem['kind'], () => string>;
		failed: string | null;
		onjob: (id: string) => void;
	} = $props();

	const whole = $derived(items.filter(inWhole));
	const here = $derived(whole.filter((i) => i.exists && i.kind !== 'panel').length);
	const blocked = $derived(whole.filter((i) => blockedInWhole(i, whole) !== null));
	const counts = $derived(
		[...new Set(whole.map((i) => i.kind))].map((kind) => ({
			label: labels[kind](),
			value: String(whole.filter((i) => i.kind === kind).length)
		}))
	);
	const after: Record<RestoreAfter, () => string> = {
		dns: m.restore_all_after_dns,
		server: m.restore_all_after_server,
		users: m.restore_all_after_users,
		disks: m.restore_all_after_disks,
		depot: m.restore_all_after_depot,
		hooks: m.restore_all_after_hooks,
		certs: m.restore_all_after_certs,
		missing: m.restore_all_after_missing
	};
	let asking = $state(false);
	const blockedNames = $derived(blocked.map((i) => i.name).join(', '));
</script>

<CardGrid>
	<SectionCard
		title={m.restore_all_title()}
		description={m.restore_all_desc()}
		layout="stack"
		data-testid="restore-all"
	>
		{#snippet tools()}
			<RefreshButton scope="backups" />
		{/snippet}
		{#if failed}
			<FormError title={m.restore_load_error()} message={failed} />
		{:else}
			<KeyValue items={counts} />
			<Muted>{m.restore_all_steps()}</Muted>
			{#if blocked.length > 0}
				<Muted>{m.restore_all_blocked({ names: blockedNames })}</Muted>
			{/if}
			<div>
				<Button class="tap" disabled={whole.length === 0} onclick={() => (asking = true)}>
					{m.restore_all_button()}
				</Button>
			</div>
		{/if}
	</SectionCard>
	<SectionCard title={m.restore_all_after_title()} layout="stack">
		<ul class="list-disc space-y-1 pl-5 text-sm">
			{#each RESTORE_AFTER as line (line)}
				<li>{after[line]()}</li>
			{/each}
		</ul>
	</SectionCard>
</CardGrid>

<FormDialog
	bind:open={asking}
	danger={here > 0}
	title={m.restore_all_confirm_title({ count: whole.length })}
	description={here > 0
		? m.restore_all_confirm_replace({ count: here })
		: m.restore_all_confirm_new()}
	action={act('placeAll')}
	submitLabel={m.restore_all_title()}
	onjob={(id: string) => onjob(id)}
>
	{#if here > 0}
		<SaveFirst id="restore-all-save-first" help={m.restore_save_first_whole()} />
	{/if}
</FormDialog>
