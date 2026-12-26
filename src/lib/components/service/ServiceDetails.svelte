<script lang="ts">
	// What systemd says about one service, as label/value rows: the service page and the panel
	// home's Caddy dialog show it through this one list.
	import KeyValue from '#lib/components/app/KeyValue.svelte';
	import { formatBytes, formatDateTime, formatDuration } from '#lib/format.js';
	import * as m from '#lib/paraglide/messages.js';
	import { enabledLabel, resultLabel, stateLabel } from '#lib/service-labels.js';
	import type { ServiceDetail } from '#lib/server/host/system.js';

	let { service }: { service: ServiceDetail } = $props();

	const dash = '—';
	const items = $derived(
		service
			? [
					{ label: m.services_detail_description(), value: service.description || dash },
					{ label: m.services_detail_load(), value: service.load, mono: true },
					{ label: m.services_detail_active(), value: stateLabel(service.active) },
					{ label: m.services_detail_sub(), value: service.sub, mono: true },
					{ label: m.services_detail_enabled(), value: enabledLabel(service.enabled) },
					{
						label: m.services_detail_pid(),
						value: service.mainPid > 0 ? String(service.mainPid) : dash,
						mono: true
					},
					{
						label: m.services_detail_started(),
						value: service.startedAt ? formatDateTime(service.startedAt) : dash
					},
					{
						label: m.services_detail_memory(),
						value: service.memoryBytes === null ? dash : formatBytes(service.memoryBytes)
					},
					{
						label: m.services_detail_cpu(),
						value:
							service.cpuMs === null
								? dash
								: service.cpuMs < 60_000
									? `${(service.cpuMs / 1000).toFixed(1)} s`
									: formatDuration(Math.round(service.cpuMs / 1000))
					},
					{ label: m.services_detail_restarts(), value: String(service.restarts) },
					{
						label: m.services_detail_fragment(),
						value: service.fragmentPath || dash,
						mono: true
					},
					{ label: m.services_detail_result(), value: resultLabel(service.result) }
				]
			: []
	);
</script>

<KeyValue {items} />
