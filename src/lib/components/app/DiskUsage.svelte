<script lang="ts">
	// How full a disk is: the amounts, the percentage and a bar.
	import * as Progress from '#lib/components/ui/progress/index.js';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import { diskTone } from '#lib/components/app/tone.js';
	import * as m from '#lib/paraglide/messages.js';

	let { used, total, mount }: { used: number; total: number; mount: string } = $props();
	const toneClass = { ok: '', warn: 'text-warning', err: 'text-destructive' };
	const pct = $derived(total > 0 ? (used / total) * 100 : 0);
</script>

<div class="flex flex-col gap-1.5">
	<div class="flex flex-wrap justify-between gap-x-2 text-sm tabular-nums">
		<span>{m.disk_usage({ used: formatBytes(used), total: formatBytes(total) })}</span>
		<span class={toneClass[diskTone(pct)]}>
			{formatPercent(pct)}
		</span>
	</div>
	<Progress.Root value={pct} aria-label={m.disk_usage_aria({ mount })} />
</div>
