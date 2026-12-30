<script lang="ts">
	// What a server last said of itself, with the time when it no longer answers.
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { ServerView } from '#lib/servers.js';

	let { server = $bindable(null) }: { server: ServerView | null } = $props();

	const used = (of: { usedBytes: number; totalBytes: number }): string =>
		m.servers_used({ used: formatBytes(of.usedBytes), total: formatBytes(of.totalBytes) });
	const items = $derived.by(() => {
		const f = server?.figures;
		if (!f) return [];
		return [
			{ label: m.servers_hostname(), value: f.hostname, mono: true },
			{ label: m.servers_panel_version(), value: f.version },
			{ label: m.servers_uptime(), value: formatDuration(f.uptimeSec) },
			{
				label: m.servers_col_cpu(),
				value: f.cpuPct === null ? m.docker_value_none() : formatPercent(f.cpuPct)
			},
			{
				label: m.servers_load({ cores: f.cores }),
				value: f.load?.map((n) => n.toFixed(2)).join(' · ') ?? m.docker_value_none()
			},
			{
				label: m.servers_col_memory(),
				value: f.memory ? used(f.memory) : m.docker_value_none()
			},
			{ label: m.servers_col_disk(), value: used(f.disk) }
		];
	});
</script>

<ViewDialog
	bind:open={() => server !== null, (open) => !open && (server = null)}
	title={server?.name ?? ''}
	description={server?.url ?? m.servers_this()}
	testid="server-details"
>
	{#if server}
		<div class="flex min-w-0 flex-col gap-4">
			{#if server.unsure || (server.state !== 'up' && server.lastError)}
				<Notice tone="warn">
					{server.lastAt
						? m.servers_stale({
								time: formatDateTime(server.lastAt),
								reason: server.lastError ?? ''
							})
						: server.lastError}
				</Notice>
			{/if}
			<KeyValue {items} />
			<section class="flex min-w-0 flex-col gap-2">
				<h3 class="text-sm font-medium">{m.servers_open_alerts()}</h3>
				{#each server.alerts as a, i (i)}
					<div class="flex min-w-0 flex-wrap items-center gap-2 text-sm">
						<StatusBadge
							tone={a.severity === 'critical' ? 'err' : 'warn'}
							text={a.severity === 'critical'
								? m.notif_severity_critical()
								: m.notif_severity_warning()}
						/>
						<span class="min-w-0 wrap-anywhere">{a.title}</span>
						<Muted as="span">{formatDateTime(a.since)}</Muted>
					</div>
				{:else}
					<Muted>{m.servers_alerts_none()}</Muted>
				{/each}
			</section>
		</div>
	{/if}
</ViewDialog>
