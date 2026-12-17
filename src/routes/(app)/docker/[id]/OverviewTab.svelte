<script lang="ts">
	import CardGrid from '#lib/components/app/CardGrid.svelte';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import LinkedSitesCard from '#lib/components/app/LinkedSitesCard.svelte';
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
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import Notice from '#lib/components/app/Notice.svelte';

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

	type EnvVar = Detail['env'][number];
</script>

{#if container.state === 'restarting'}
	<Notice tone="err" title={m.docker_loop_title()} testid="restart-loop">
		{detail.exitCode === 0
			? m.docker_loop_finished()
			: m.docker_loop_failed({ code: detail.exitCode ?? 1 })}
	</Notice>
{/if}

{#snippet envTools()}
	<SwitchField id="env-reveal" label={m.docker_env_reveal()} bind:checked={reveal} />
{/snippet}

<CardGrid>
	<SectionCard title={m.docker_overview_title()} description={m.docker_overview_desc()}>
		{#snippet tools()}
			<RefreshButton scope="container" />
			{#if editable}
				<HeaderIconButton
					label={m.docker_edit()}
					icon={PencilIcon}
					onclick={() => (active = { kind: 'edit', container, form })}
				/>
			{/if}
			{#if container.own}
				<HeaderIconButton
					label={m.docker_update()}
					icon={DownloadIcon}
					onclick={() => (active = { kind: 'update', container })}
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
		{/snippet}

		<KeyValue {items} />
	</SectionCard>

	{#if container.target || container.sites.length > 0}
		{@const target = container.target}
		<LinkedSitesCard
			sites={container.sites}
			description={m.docker_sites_desc()}
			empty={{ title: m.docker_sites_empty_title(), description: m.docker_sites_empty_desc() }}
			testid="container-sites"
			onadd={target ? () => (active = { kind: 'addSite', targets: [target] }) : undefined}
		/>
	{/if}

	<SectionCard
		title={m.docker_env_title()}
		description={m.docker_env_desc()}
		tools={detail.env.some((e) => e.secret) ? envTools : undefined}
	>
		<RecordTable
			label={m.docker_env_title()}
			testid="env-table"
			items={detail.env}
			empty={{
				icon: ListIcon,
				title: m.docker_env_empty_title(),
				description: m.docker_env_empty_desc()
			}}
			rowKey={(e: EnvVar) => e.key}
			row={(e: EnvVar) => ({ 'data-env-key': e.key })}
			columns={[
				{ label: m.docker_col_env_key(), mono: true, text: (e: EnvVar) => e.key },
				{
					label: m.docker_col_env_value(),
					mono: true,
					text: (e: EnvVar) => (e.secret && !reveal ? '••••••••' : e.value)
				}
			]}
		/>
	</SectionCard>
</CardGrid>
