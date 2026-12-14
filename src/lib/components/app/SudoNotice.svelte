<script lang="ts">
	import { page } from '$app/state';
	import ShieldAlertIcon from '@lucide/svelte/icons/shield-alert';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import * as m from '#lib/paraglide/messages.js';

	let { active }: { active: boolean } = $props();
	const href = $derived(
		`${localizeHref('/sudo')}?next=${encodeURIComponent(page.url.pathname + page.url.search)}`
	);
</script>

{#if !active}
	<Alert.Root role="status">
		<ShieldAlertIcon />
		<Alert.Title>{m.sudo_notice_title()}</Alert.Title>
		<Alert.Description>
			<span>{m.sudo_notice_description()}</span>
			<Button {href} variant="secondary" class="mt-2">{m.sudo_notice_action()}</Button>
		</Alert.Description>
	</Alert.Root>
{/if}
