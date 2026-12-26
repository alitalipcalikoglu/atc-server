<script lang="ts">
	// What ATC Server itself costs this machine: the panel's and the agent's memory, CPU, open files
	// and event loop delay, how long answers and agent calls took in the last minute, the cache hit
	// rate, the panel database and its last care, heavy jobs, and the last day of CPU and memory.
	import { page } from '$app/state';
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import MetricChart from '#lib/components/app/MetricChart.svelte';
	import RefreshButton from '#lib/components/app/RefreshButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import { formatBytes, formatDateTime, formatDuration, formatPercent } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { SelfUsage } from '#lib/shared/agent/ops.js';
	import type { MinuteFigures } from '#lib/shared/node/minute-window.js';
	import type { SelfView } from '#lib/server/panel/self.js';
	import type { EndText } from '#lib/server/host/unit-restarts.js';

	let { self }: { self: SelfView } = $props();

	const usage = (u: SelfUsage | null): string =>
		u
			? m.server_self_usage({
					memory: formatBytes(u.rssBytes),
					cpu: u.cpuPct == null ? m.server_self_cpu_pending() : formatPercent(u.cpuPct),
					fds: String(u.fds ?? '?'),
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
	const timing = (f: MinuteFigures, text: (p: { count: string; p95: string }) => string): string =>
		f.n === 0 || f.p95 === null
			? m.server_self_none()
			: text({ count: String(f.n), p95: String(Math.round(f.p95)) });
	const care = $derived.by(() => {
		const c = self.dbCare;
		if (!c) return m.server_self_care_none({ time: self.careTime });
		const held = Math.round(c.ms.vacuumStepMax);
		const check =
			c.ms.check === null
				? ''
				: m.server_self_care_check({
						ms: String(Math.round(c.ms.check)),
						result: c.check === 'ok' ? m.server_self_care_ok() : m.server_self_care_bad()
					});
		const busy = c.busyNights > 0 ? m.server_self_care_busy({ nights: c.busyNights }) : '';
		return m.server_self_care_value({
			at: formatDateTime(c.at),
			ms: String(held),
			check: check + busy
		});
	});
	const tasks = $derived(
		self.tasks.failed.length === 0
			? m.server_self_tasks_ok({ count: self.tasks.count })
			: m.server_self_tasks_failed({
					count: self.tasks.count,
					failed: self.tasks.failed.map((t) => `${t.task} (${t.error ?? '?'})`).join(', ')
				})
	);

	const endReason: Record<EndText, (p: { reason: string }) => string> = {
		process_end_oom: m.server_self_end_oom,
		process_end_error: m.server_self_end_error,
		process_end_signal: m.server_self_end_signal,
		process_end_timeout: m.server_self_end_timeout,
		process_end_exit: m.server_self_end_exit,
		process_end_other: m.server_self_end_other
	};
	const ends = $derived(
		self.ends.length === 0
			? m.server_self_ends_none()
			: self.ends
					.map((e) =>
						(e.who === 'panel' ? m.server_self_ends_panel : m.server_self_ends_agent)({
							at: formatDateTime(e.at),
							reason: endReason[e.text]({ reason: e.reason ?? '?' })
						})
					)
					.join(' · ')
	);

	const items = $derived([
		{ label: m.server_self_panel(), value: usage(self.panel) },
		{ label: m.server_self_panel_delay(), value: delay(self.panel) },
		{ label: m.server_self_agent(), value: usage(self.agent) },
		{ label: m.server_self_agent_delay(), value: delay(self.agent) },
		{ label: m.server_self_pages(), value: timing(self.pages, m.server_self_timing) },
		{ label: m.server_self_api(), value: timing(self.api, m.server_self_timing) },
		{ label: m.server_self_agent_calls(), value: timing(self.agentCalls, m.server_self_calls) },
		{
			label: m.server_self_op_wait(),
			value: self.agent
				? timing(
						{ n: self.agent.opWaits ?? 0, p50: null, p95: self.agent.opWaitP95Ms ?? null },
						m.server_self_waits
					)
				: m.server_self_agent_unknown()
		},
		{
			label: m.server_self_cache(),
			value:
				self.cache.pct === null
					? m.server_self_none()
					: m.server_self_cache_value({
							pct: formatPercent(self.cache.pct),
							hits: String(self.cache.hits),
							total: String(self.cache.hits + self.cache.misses)
						})
		},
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
		{ label: m.server_self_care(), value: care },
		{
			label: m.server_self_uptime(),
			value: m.server_self_uptime_value({
				running: self.uptime.running,
				waiting: self.uptime.waiting,
				seconds: Math.round(self.uptime.maxDelayMs / 1000)
			})
		},
		{ label: m.server_self_tasks(), value: tasks },
		{ label: m.server_self_ends(), value: ends },
		{
			label: m.server_self_errors(),
			value: m.server_self_errors_value({
				panel: String(self.panel.unhandled ?? 0),
				agent: String(self.agent?.unhandled ?? 0)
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
	const series = (key: 'Cpu' | 'Rss') => [
		{ key: `panel${key}`, label: m.server_self_panel(), color: 'var(--chart-1)' },
		{ key: `agent${key}`, label: m.server_self_agent(), color: 'var(--chart-2)' }
	];
	// a missing agent figure is drawn as 0 rather than breaking the line
	const points = $derived(
		self.history.map((p) => ({
			at: p.at,
			panelCpu: p.panelCpu,
			agentCpu: p.agentCpu ?? 0,
			panelRss: p.panelRss,
			agentRss: p.agentRss ?? 0
		}))
	);
</script>

<SectionCard
	title={m.server_self_title({ name: page.data.appName })}
	description={m.server_self_description()}
>
	{#snippet tools()}
		<RefreshButton scope="server" />
	{/snippet}
	<div class="flex min-w-0 flex-col gap-6">
		<KeyValue {items} />
		{#if points.length > 1}
			<div class="grid min-w-0 gap-4 lg:grid-cols-2">
				<div class="flex min-w-0 flex-col gap-2">
					<h3 class="text-sm font-medium">{m.server_self_cpu_chart()}</h3>
					<MetricChart
						title={m.server_self_cpu_chart()}
						data={points}
						series={series('Cpu')}
						format="percent"
						range="24h"
					/>
				</div>
				<div class="flex min-w-0 flex-col gap-2">
					<h3 class="text-sm font-medium">{m.server_self_mem_chart()}</h3>
					<MetricChart
						title={m.server_self_mem_chart()}
						data={points}
						series={series('Rss')}
						format="bytes"
						range="24h"
					/>
				</div>
			</div>
		{/if}
	</div>
</SectionCard>
