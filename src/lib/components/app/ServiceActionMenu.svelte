<script lang="ts">
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import { isActionAllowed, type ServiceAction } from '#lib/services.js';
	import SquareIcon from '@lucide/svelte/icons/square';
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import PowerOffIcon from '@lucide/svelte/icons/power-off';
	import PowerIcon from '@lucide/svelte/icons/power';
	import PlayIcon from '@lucide/svelte/icons/play';
	import type { Component } from 'svelte';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';

	let {
		name,
		active,
		enabled,
		busy = false,
		primary,
		compact = false,
		run
	}: {
		name: string;
		active: string;
		enabled: string;
		busy?: boolean;
		/** A verb shown as its own button left of the menu (the detail page puts restart there). */
		primary?: ServiceAction;
		/** Header form: the primary verb is an icon button and the menu trigger matches it. */
		compact?: boolean;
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

	const icons: Record<ServiceAction, Component> = {
		start: PlayIcon,
		stop: SquareIcon,
		restart: RotateCcwIcon,
		reload: RefreshCwIcon,
		enable: PowerIcon,
		disable: PowerOffIcon
	};

	const verbs = $derived.by((): ServiceAction[] => {
		const list: ServiceAction[] = active === 'active' ? ['restart', 'reload', 'stop'] : ['start'];
		if (enabled === 'enabled') list.push('disable');
		else if (enabled === 'disabled') list.push('enable');
		return list.filter((v) => isActionAllowed(name, v));
	});
	const primaryVerb = $derived(primary && verbs.includes(primary) ? primary : null);
	const menuVerbs = $derived(verbs.filter((v) => v !== primaryVerb));
</script>

{#if primaryVerb && compact}
	<HeaderIconButton
		label={labels[primaryVerb]()}
		icon={icons[primaryVerb]}
		disabled={busy}
		onclick={() => run(name, primaryVerb)}
	/>
{:else if primaryVerb}
	<Button class="tap" disabled={busy} onclick={() => run(name, primaryVerb)}>
		{labels[primaryVerb]()}
	</Button>
{/if}
{#if menuVerbs.length}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger disabled={busy}>
			{#snippet child({ props })}
				<Button
					{...props}
					variant={compact ? 'secondary' : 'outline'}
					size="icon"
					class="tap"
					aria-label={m.services_actions_menu({ name })}
				>
					<EllipsisIcon />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end">
			{#each menuVerbs as verb (verb)}
				<DropdownMenu.Item class="tap" onSelect={() => run(name, verb)}>
					{labels[verb]()}
				</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/if}
