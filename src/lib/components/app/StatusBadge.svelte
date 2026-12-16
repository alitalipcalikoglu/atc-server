<script lang="ts">
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import TriangleAlertIcon from '@lucide/svelte/icons/triangle-alert';
	import OctagonXIcon from '@lucide/svelte/icons/octagon-x';
	import InfoIcon from '@lucide/svelte/icons/info';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import type { Tone } from './tone.js';

	/** `icon={false}` drops the tone glyph: a plain label (a tag) rather than a state. */
	let { tone, text, icon = true }: { tone: Tone; text: string; icon?: boolean } = $props();

	const toneClass: Record<Tone, string> = {
		ok: 'border-success/30 bg-success/15 text-success',
		warn: 'border-warning/30 bg-warning/15 text-warning',
		err: 'border-destructive/30 bg-destructive/15 text-destructive',
		info: 'border-info/30 bg-info/15 text-info',
		muted: 'border-border bg-muted text-muted-foreground'
	};
	const icons = {
		ok: CircleCheckIcon,
		warn: TriangleAlertIcon,
		err: OctagonXIcon,
		info: InfoIcon,
		// a minus sign reads as a dash in front of the label, so a neutral state has no glyph
		muted: null
	};
	const Icon = $derived(icons[tone]);
</script>

<Badge variant="outline" class={toneClass[tone]}>
	{#if icon && Icon}<Icon aria-hidden="true" />{/if}
	{text}
</Badge>
