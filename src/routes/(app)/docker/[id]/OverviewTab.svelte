<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import { isRunning, type ContainerSummary } from '#lib/docker.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';

	type Detail = {
		created: string | null;
		startedAt: string | null;
		exitCode: number | null;
		restartPolicy: string;
		health: string | null;
		envNames: string[];
		mounts: { type: string; source: string; destination: string }[];
		networks: string[];
		ports: string[];
	};
	let { container, detail }: { container: ContainerSummary; detail: Detail } = $props();

	const none = m.docker_value_none;
	const items = $derived([
		{ label: m.docker_kv_image(), value: container.image, mono: true },
		{
			label: m.docker_kv_created(),
			value: detail.created ? formatDateTime(detail.created) : none()
		},
		{
			label: m.docker_kv_started(),
			value: detail.startedAt ? formatDateTime(detail.startedAt) : none()
		},
		{ label: m.docker_kv_status(), value: container.status },
		{
			label: m.docker_kv_exit_code(),
			value:
				!isRunning(container.state) && detail.exitCode !== null ? String(detail.exitCode) : none()
		},
		{ label: m.docker_kv_env(), value: String(detail.envNames.length) },
		{
			label: m.docker_kv_mounts(),
			value:
				detail.mounts.length > 0
					? detail.mounts.map((x) => `${x.source} → ${x.destination}`).join(', ')
					: none(),
			mono: detail.mounts.length > 0
		},
		{
			label: m.docker_kv_networks(),
			value: detail.networks.length > 0 ? detail.networks.join(', ') : none(),
			mono: detail.networks.length > 0
		},
		{
			label: m.docker_kv_ports(),
			value: detail.ports.length > 0 ? detail.ports.join(', ') : none(),
			mono: detail.ports.length > 0
		},
		{ label: m.docker_kv_restart_policy(), value: detail.restartPolicy || none(), mono: true },
		{ label: m.docker_kv_health(), value: detail.health ?? none() }
	]);
</script>

<Card.Root>
	<Card.Header>
		<Card.Title><h2>{m.docker_overview_title()}</h2></Card.Title>
		<Card.Description>{m.docker_overview_desc()}</Card.Description>
	</Card.Header>
	<Card.Content>
		<KeyValue {items} />
	</Card.Content>
</Card.Root>
