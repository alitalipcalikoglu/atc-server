<script lang="ts">
	// The box of every password and key: hidden while it is typed, with a button that shows it.
	import EyeIcon from '@lucide/svelte/icons/eye';
	import EyeOffIcon from '@lucide/svelte/icons/eye-off';
	import type { ComponentProps } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		value = $bindable(''),
		shown = $bindable(false),
		class: className,
		...rest
	}: Omit<ComponentProps<typeof Input>, 'type' | 'files' | 'value'> & {
		value?: string;
		/** Whether what is typed can be read; bound by two boxes that show and hide together. */
		shown?: boolean;
	} = $props();
	const label = $derived(shown ? m.secret_hide_typed() : m.secret_show_typed());
</script>

<div class="relative min-w-0 flex-1">
	<!-- the field component around it draws the label; dup-check: allow unnamed-field -->
	<Input {...rest} type={shown ? 'text' : 'password'} bind:value class={['tap pr-11', className]} />
	<Button
		variant="ghost"
		size="icon"
		class="absolute inset-y-0 right-0"
		aria-label={label}
		title={label}
		aria-pressed={shown}
		disabled={rest.disabled}
		onclick={() => (shown = !shown)}
	>
		{#if shown}<EyeOffIcon aria-hidden="true" />{:else}<EyeIcon aria-hidden="true" />{/if}
	</Button>
</div>
