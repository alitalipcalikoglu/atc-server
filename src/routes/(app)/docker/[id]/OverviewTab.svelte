<script lang="ts">
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import EmptyState from '#lib/components/app/EmptyState.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import ListIcon from '@lucide/svelte/icons/list';
	import {
		isRunning,
		type ActiveDocker,
		type ContainerForm,
		type ContainerSummary
	} from '#lib/docker.js';
	import { healthLabel, stateLabel } from '#lib/docker-labels.js';
	import { formatDateTime } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import SquareIcon from '@lucide/svelte/icons/square';
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import PlayIcon from '@lucide/svelte/icons/play';
	import PencilIcon from '@lucide/svelte/icons/pencil';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import ListHeader from '#lib/components/app/ListHeader.svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';

	type Detail = {
		created: string | null;
		startedAt: string | null;
		exitCode: number | null;
		restartPolicy: string;
		health: string | null;
		env: { key: string; value: string; secret: boolean }[];
		mounts: { type: string; source: string; destination: string }[];
		networks: string[];
		ports: string[];
	};
	let {
		container,
		detail,
		editable,
		form,
		active = $bindable(null)
	}: {
		container: ContainerSummary;
		detail: Detail;
		editable: boolean;
		form: ContainerForm;
		active: ActiveDocker;
	} = $props();

	const none = m.docker_value_none;
	let reveal = $state(false);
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
		{ label: m.docker_kv_status(), value: stateLabel(container.state) },
		{
			label: m.docker_kv_exit_code(),
			value:
				container.state !== 'running' && detail.exitCode !== null ? String(detail.exitCode) : none()
		},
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
		{ label: m.docker_kv_health(), value: healthLabel(detail.health) }
	]);
</script>

{#if container.state === 'restarting'}
	<Alert.Root variant="destructive" data-testid="restart-loop">
		<Alert.Title>{m.docker_loop_title()}</Alert.Title>
		<Alert.Description>
			{detail.exitCode === 0
				? m.docker_loop_finished()
				: m.docker_loop_failed({ code: detail.exitCode ?? 1 })}
		</Alert.Description>
	</Alert.Root>
{/if}

<CardGrid>
	<Card.Root>
		<ListHeader title={m.docker_overview_title()} description={m.docker_overview_desc()}>
			<RefreshButton scope="container" />
			{#if editable}
				<HeaderIconButton
					label={m.docker_edit()}
					icon={PencilIcon}
					onclick={() => (active = { kind: 'edit', container, form })}
				/>
			{/if}
			{#if isRunning(container.state)}
				<HeaderIconButton
					label={m.docker_stop()}
					icon={SquareIcon}
					onclick={() => (active = { kind: 'stop', container })}
				/>
			{:else}
				<HeaderIconButton
					label={m.docker_start()}
					icon={PlayIcon}
					onclick={() => (active = { kind: 'start', container })}
				/>
			{/if}
			<HeaderIconButton
				label={m.docker_restart()}
				icon={RotateCcwIcon}
				onclick={() => (active = { kind: 'restart', container })}
			/>
		</ListHeader>
		<Card.Content>
			<KeyValue {items} />
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<Card.Title><h2>{m.docker_env_title()}</h2></Card.Title>
			<Card.Description>{m.docker_env_desc()}</Card.Description>
			{#if detail.env.some((e) => e.secret)}
				<Card.Action>
					<div class="flex items-center gap-2">
						<Label for="env-reveal" class="text-sm font-normal">{m.docker_env_reveal()}</Label>
						<Switch id="env-reveal" bind:checked={reveal} />
					</div>
				</Card.Action>
			{/if}
		</Card.Header>
		<Card.Content>
			{#if detail.env.length === 0}
				<EmptyState
					icon={ListIcon}
					title={m.docker_env_empty_title()}
					description={m.docker_env_empty_desc()}
				/>
			{:else}
				<Table.Root aria-label={m.docker_env_title()} data-testid="env-table">
					<Table.Header>
						<Table.Row>
							<Table.Head>{m.docker_col_env_key()}</Table.Head>
							<Table.Head>{m.docker_col_env_value()}</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each detail.env as e (e.key)}
							<Table.Row data-env-key={e.key}>
								<Table.Cell class="font-mono text-sm break-all">{e.key}</Table.Cell>
								<Table.Cell class="font-mono text-sm break-all">
									{e.secret && !reveal ? '••••••••' : e.value}
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			{/if}
		</Card.Content>
	</Card.Root>
</CardGrid>
