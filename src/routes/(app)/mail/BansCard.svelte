<script lang="ts">
	// Mail › Server: the addresses shut out after wrong passwords.
	import LockOpenIcon from '@lucide/svelte/icons/lock-open';
	import ShieldCheckIcon from '@lucide/svelte/icons/shield-check';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { RowActions } from '#lib/row-actions.svelte.js';

	let { bans }: { bans: string[] | null } = $props();
	const verbs = new RowActions();
</script>

<SectionCard
	title={m.mail_bans_title()}
	icon={ShieldCheckIcon}
	description={m.mail_bans_desc()}
	data-testid="mail-bans"
>
	{#snippet tools()}<RefreshButton scope="mail" />{/snippet}
	<RecordTable
		label={m.mail_bans_title()}
		testid="mail-ban-rows"
		items={bans ?? []}
		empty={{
			icon: ShieldCheckIcon,
			title: bans ? m.mail_bans_empty_title() : m.mail_bans_unknown(),
			description: m.mail_bans_empty_desc()
		}}
		rowKey={(a: string) => a}
		columns={[{ label: m.mail_bans_address(), main: true, wrap: true, text: (a: string) => a }]}
	>
		{#snippet actions(address: string)}
			<ConfirmButton
				iconComponent={LockOpenIcon}
				label={m.mail_bans_lift()}
				title={m.mail_bans_lift_title()}
				description={m.mail_bans_lift_desc({ address })}
				confirmLabel={m.mail_bans_lift()}
				onconfirm={() =>
					verbs.run('unban', { address }, () => m.mail_bans_lifted({ address }), { key: address })}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>
