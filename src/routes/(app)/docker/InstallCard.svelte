<script lang="ts">
	import ContainerIcon from '@lucide/svelte/icons/container';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { onopen, stopped = false }: { onopen?: () => void; stopped?: boolean } = $props();
</script>

<Card.Root data-testid="docker-install">
	<Card.Header>
		<Card.Title>
			<h2 class="flex items-center gap-2">
				<ContainerIcon class="size-5" aria-hidden="true" />
				{stopped ? m.docker_stopped_title() : m.docker_install_title()}
			</h2>
		</Card.Title>
		<Card.Description>
			{stopped ? m.docker_stopped_desc() : m.docker_install_desc()}
		</Card.Description>
	</Card.Header>
	{#if !stopped}
		<Card.Content class="flex flex-col gap-4">
			<ul class="list-disc space-y-1 pl-5 text-sm">
				<li>{m.docker_install_item_repo()}</li>
				<li>{m.docker_install_item_bind()}</li>
				<li>{m.docker_install_item_network()}</li>
			</ul>
			<div>
				<Button class="tap" onclick={onopen}>{m.docker_install()}</Button>
			</div>
		</Card.Content>
	{/if}
</Card.Root>
