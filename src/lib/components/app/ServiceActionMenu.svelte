<script lang="ts">
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import { isActionAllowed, type ServiceAction } from '#lib/services.js';

	let {
		name,
		active,
		enabled,
		busy = false,
		run
	}: {
		name: string;
		active: string;
		enabled: string;
		busy?: boolean;
		run: (unit: string, verb: ServiceAction) => void;
	} = $props();

	const labels: Record<ServiceAction, () => string> = {
		start: m.services_action_start,
		stop: m.services_action_stop,
		restart: m.services_action_restart,
		reload: m.services_action_reload,
		enable: m.services_action_enable,
		disable: m.services_action_disable
	};

	const verbs = $derived.by((): ServiceAction[] => {
		const list: ServiceAction[] = active === 'active' ? ['restart', 'reload', 'stop'] : ['start'];
		if (enabled === 'enabled') list.push('disable');
		else if (enabled === 'disabled') list.push('enable');
		return list.filter((v) => isActionAllowed(name, v));
	});
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger disabled={busy}>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="outline"
				size="icon"
				class="tap"
				aria-label={m.services_actions_menu({ name })}
			>
				<EllipsisIcon />
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end">
		{#each verbs as verb (verb)}
			<DropdownMenu.Item class="tap" onSelect={() => run(name, verb)}>
				{labels[verb]()}
			</DropdownMenu.Item>
		{/each}
	</DropdownMenu.Content>
</DropdownMenu.Root>
