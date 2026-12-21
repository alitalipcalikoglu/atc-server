<script lang="ts">
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import AddButton from '#lib/components/app/AddButton.svelte';
	import DangerIconButton from '#lib/components/app/DangerIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import type { ActiveDocker, RegistryAccountView } from '#lib/docker.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		registries,
		active = $bindable(null)
	}: { registries: readonly RegistryAccountView[]; active: ActiveDocker } = $props();
</script>

<SectionCard title={m.docker_registry_title()} description={m.docker_registry_desc()}>
	{#snippet tools()}
		<RefreshButton scope="docker" />
		<AddButton label={m.docker_registry_add()} onclick={() => (active = { kind: 'addRegistry' })} />
	{/snippet}
	<RecordTable
		label={m.docker_registry_title()}
		testid="registries"
		items={registries}
		empty={{
			icon: KeyRoundIcon,
			title: m.docker_registry_empty_title(),
			description: m.docker_registry_empty_desc()
		}}
		rowKey={(r: RegistryAccountView) => r.host}
		row={(r: RegistryAccountView) => ({ 'data-testid': 'registry-row', 'data-host': r.host })}
		columns={[
			{
				label: m.docker_registry_field_host(),
				main: true,
				text: (r: RegistryAccountView) => r.host
			},
			{ label: m.docker_registry_field_user(), text: (r: RegistryAccountView) => r.user },
			{
				label: m.docker_registry_col_checked(),
				hideBelow: 'sm',
				muted: true,
				text: (r: RegistryAccountView) => formatDateTime(r.checkedAt)
			}
		]}
	>
		{#snippet actions(r: RegistryAccountView)}
			<DangerIconButton
				label={m.docker_registry_remove({ host: r.host })}
				onclick={() => (active = { kind: 'removeRegistry', registry: r })}
			/>
		{/snippet}
	</RecordTable>
</SectionCard>
