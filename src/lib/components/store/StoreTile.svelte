<script lang="ts">
	// A store app's mark: the first letter of its name on its colour (no third-party logos).
	let { name, color, size = 40 }: { name: string; color: string; size?: number } = $props();
	const letter = $derived(name.trim().charAt(0).toUpperCase() || '?');
</script>

<svg
	width={size}
	height={size}
	viewBox="0 0 40 40"
	class="shrink-0"
	aria-hidden="true"
	data-testid="store-tile"
>
	<rect width="40" height="40" rx="9" fill={color} />
	<text
		x="20"
		y="21"
		text-anchor="middle"
		dominant-baseline="middle"
		font-size="20"
		font-weight="600"
		fill="#fff"
	>
		{letter}
	</text>
</svg>
