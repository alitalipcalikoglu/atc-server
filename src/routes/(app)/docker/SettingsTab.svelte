<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { ActiveDocker } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';

	type Status = {
		running: boolean;
		version: string | null;
		apiVersion: string | null;
		containers: { total: number; running: number };
		images: number;
	};
	let { status, active = $bindable(null) }: { status: Status; active: ActiveDocker } = $props();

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
	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.docker_daemon_title()}</h2></Card.Title>
			<Card.Description>{m.docker_daemon_desc()}</Card.Description>
		</Card.Header>
		<Card.Content class="flex flex-col gap-4">
			<div data-testid="daemon-status">
				<StatusBadge
					tone={status.running ? 'ok' : 'err'}
					text={status.running ? m.docker_daemon_running() : m.docker_daemon_stopped()}
				/>
			</div>
			<KeyValue {items} />
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.docker_cleanup_title()}</h2></Card.Title>
			<Card.Description>{m.docker_cleanup_desc()}</Card.Description>
		</Card.Header>
		<Card.Content>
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
		</Card.Content>
	</Card.Root>
</CardGrid>
