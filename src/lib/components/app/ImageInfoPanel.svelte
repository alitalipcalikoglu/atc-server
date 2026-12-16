<script lang="ts">
	// What became of reading the picked image's registry config: loading, not found, no build for
	// this server's processor, or nothing to keep it running. Silent when all is well.
	import * as Alert from '#lib/components/ui/alert/index.js';
	import type { ImageInfoResult } from '#lib/docker-image.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		loading,
		result,
		commandSet
	}: { loading: boolean; result: ImageInfoResult | null; commandSet: boolean } = $props();
</script>

<div class="flex min-w-0 flex-col gap-3" aria-live="polite" data-testid="image-info">
	{#if loading}
		<p class="text-sm text-muted-foreground" aria-busy="true">{m.docker_image_info_loading()}</p>
	{:else if result && !result.ok}
		<Alert.Root variant={result.reason === 'not_found' ? 'destructive' : 'default'}>
			<Alert.Description>
				{result.reason === 'not_found'
					? m.docker_image_info_not_found()
					: m.docker_image_info_failed()}
			</Alert.Description>
		</Alert.Root>
	{:else if result?.ok && !result.info.supported}
		<Alert.Root variant="destructive">
			<Alert.Description>
				{m.docker_image_info_unsupported({ list: result.info.architectures.join(', ') })}
			</Alert.Description>
		</Alert.Root>
	{:else if result?.ok && result.info.shellOnly && !commandSet}
		<Alert.Root>
			<Alert.Description>{m.docker_image_info_shell_only()}</Alert.Description>
		</Alert.Root>
	{/if}
</div>
