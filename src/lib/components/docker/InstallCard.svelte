<script lang="ts">
	import ContainerIcon from '@lucide/svelte/icons/container';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let { onopen, stopped = false }: { onopen?: () => void; stopped?: boolean } = $props();
</script>

{#snippet steps()}
	<ul class="list-disc space-y-1 pl-5 text-sm">
		<li>{m.docker_install_item_repo()}</li>
		<li>{m.docker_install_item_bind()}</li>
		<li>{m.docker_install_item_network()}</li>
	</ul>
	<div>
		<Button class="tap" onclick={onopen}>{m.docker_install()}</Button>
	</div>
{/snippet}

<SectionCard
	title={stopped ? m.docker_stopped_title() : m.docker_install_title()}
	description={stopped ? m.docker_stopped_desc() : m.docker_install_desc()}
	icon={ContainerIcon}
	layout="stack"
	data-testid="docker-install"
	children={stopped ? undefined : steps}
/>
