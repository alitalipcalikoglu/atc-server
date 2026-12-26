<script lang="ts">
	// A QR code drawn on the server (`#lib/server/platform/qr.js`) from the panel's own text: a 2FA URI, a
	// VPN device's file. The SVG paints its own white background, as scanners expect.
	let { svg, label, testid }: { svg: string; label: string; testid?: string } = $props();
</script>

<div
	class="mx-auto size-48 overflow-hidden rounded-md border"
	role="img"
	aria-label={label}
	data-testid={testid}
>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- SVG generated server-side from the panel's own text -->
	{@html svg}
</div>
