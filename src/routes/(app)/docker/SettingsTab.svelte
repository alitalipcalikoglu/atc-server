<script lang="ts">
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { ActiveDocker, RegistryAccountView } from '#lib/docker.js';
	import RegistriesCard from './RegistriesCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	type Status = {
		running: boolean;
		version: string | null;
		apiVersion: string | null;
		containers: { total: number; running: number };
		images: number;
	};
	let {
		status,
		registries,
		active = $bindable(null)
	}: {
		status: Status;
		registries: readonly RegistryAccountView[];
		active: ActiveDocker;
	} = $props();

	const none = m.docker_value_none;
	const items = $derived([
		{ label: m.docker_kv_version(), value: status.version ?? none(), mono: true },
		{ label: m.docker_kv_api(), value: status.apiVersion ?? none(), mono: true },
		{
			label: m.docker_kv_containers(),
			value: m.docker_kv_containers_value({
				total: status.containers.total,
				running: status.containers.running
			})
		},
		{ label: m.docker_kv_images(), value: String(status.images) },
		{ label: m.docker_kv_bind(), value: '127.0.0.1', mono: true },
		{ label: m.docker_kv_network(), value: 'atc', mono: true }
	]);
</script>

<CardGrid>
	<SectionCard title={m.docker_daemon_title()} description={m.docker_daemon_desc()} layout="stack">
		<div data-testid="daemon-status">
			<StatusBadge
				tone={status.running ? 'ok' : 'err'}
				text={status.running ? m.docker_daemon_running() : m.docker_daemon_stopped()}
			/>
		</div>
		<KeyValue {items} />
	</SectionCard>

	<SectionCard title={m.docker_cleanup_title()} description={m.docker_cleanup_desc()}>
		<SettingRow label={m.docker_cleanup_label()} description={m.docker_cleanup_help()}>
			{#snippet control()}
				<Button
					type="button"
					variant="outline"
					class="tap border-destructive/50 text-destructive hover:text-destructive"
					onclick={() => (active = { kind: 'prune' })}
				>
					{m.docker_prune()}
				</Button>
			{/snippet}
		</SettingRow>
	</SectionCard>
</CardGrid>

<RegistriesCard {registries} bind:active />
