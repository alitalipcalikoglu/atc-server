<script lang="ts">
	// How full a disk is: the amounts, the percentage and a bar.
	import * as Progress from '#lib/components/ui/progress/index.js';
	import { formatBytes, formatPercent } from '#lib/format.js';
	import { diskPercent } from '#lib/shared/disk-percent.js';
	import { diskTone } from '#lib/components/app/tone.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		used,
		total,
		free = total - used,
		mount
	}: {
		used: number;
		total: number;
		/** What programs may still use: a file system keeps some back for root. */
		free?: number;
		mount: string;
	} = $props();
	const toneClass = { ok: '', warn: 'text-warning', err: 'text-destructive' };
	const pct = $derived(diskPercent({ usedBytes: used, availableBytes: Math.max(0, free) }));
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
