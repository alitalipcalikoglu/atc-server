<script lang="ts">
	// What ATC Server itself costs this machine: the panel's and the agent's memory and how long
	// their event loops were held in the last minute, the panel database on disk, and heavy jobs.
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { formatBytes, formatDuration } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { SelfUsage } from '#lib/shared/agent/ops.js';
	import type { SelfView } from '#lib/server/self.js';

	let { self }: { self: SelfView } = $props();

	const usage = (u: SelfUsage | null): string =>
		u
			? m.server_self_usage({
					memory: formatBytes(u.rssBytes),
					uptime: formatDuration(u.uptimeSec)
				})
			: m.server_self_agent_unknown();
	const delay = (u: SelfUsage | null): string =>
		u && u.loopDelayP99Ms !== null && u.loopDelayMaxMs !== null
			? m.server_self_delay({
					p99: String(Math.round(u.loopDelayP99Ms)),
					max: String(Math.round(u.loopDelayMaxMs))
				})
			: m.server_self_delay_pending();

	const items = $derived([
		{ label: m.server_self_panel(), value: usage(self.panel) },
		{ label: m.server_self_panel_delay(), value: delay(self.panel) },
		{ label: m.server_self_agent(), value: usage(self.agent) },
		{ label: m.server_self_agent_delay(), value: delay(self.agent) },
		{
			label: m.server_self_db(),
			value:
				self.dbBytes === null
					? m.server_self_agent_unknown()
					: m.server_self_db_value({
							size: formatBytes(self.dbBytes),
							wal: formatBytes(self.walBytes ?? 0)
						})
		},
		{
			label: m.server_self_heavy(),
			value: m.server_self_heavy_value({
				running: self.heavyRunning,
				waiting: self.heavyWaiting
			})
		}
	]);
</script>

<SectionCard title={m.server_self_title()} description={m.server_self_description()}>
	{#snippet tools()}
		<RefreshButton scope="server" />
	{/snippet}
	<KeyValue {items} />
</SectionCard>
