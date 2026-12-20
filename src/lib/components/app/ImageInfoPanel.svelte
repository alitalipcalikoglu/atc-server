<script lang="ts">
	// What became of reading the picked image's registry config: loading, not found, no build for
	// this server's processor, or nothing to keep it running. Silent when all is well.
	import type { ImageInfoResult } from '#lib/docker-image.js';
	import * as m from '#lib/paraglide/messages.js';
	import Notice from '#lib/components/app/Notice.svelte';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		loading,
		result,
		commandSet
	}: { loading: boolean; result: ImageInfoResult | null; commandSet: boolean } = $props();
</script>

<div class="flex min-h-5 min-w-0 flex-col gap-3" aria-live="polite" data-testid="image-info">
	{#if loading}
		<Muted aria-busy="true">{m.docker_image_info_loading()}</Muted>
	{:else if result && !result.ok}
		<Notice tone={result.reason === 'not_found' ? 'err' : 'info'}>
			{result.reason === 'not_found'
				? m.docker_image_info_not_found()
				: m.docker_image_info_failed()}
		</Notice>
	{:else if result?.ok && !result.info.supported}
		<Notice tone="err">
			{m.docker_image_info_unsupported({ list: result.info.architectures.join(', ') })}
		</Notice>
	{:else if result?.ok && result.info.shellOnly && !commandSet}
		<Notice>{m.docker_image_info_shell_only()}</Notice>
	{/if}
</div>
