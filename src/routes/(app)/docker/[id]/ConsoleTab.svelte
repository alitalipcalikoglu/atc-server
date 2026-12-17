<script lang="ts">
	import TerminalPanel from '#lib/components/app/TerminalPanel.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient } from '#lib/terminal-client.svelte.js';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import TerminalStatusBadge from '#lib/components/app/TerminalStatusBadge.svelte';

	let { id, running }: { id: string; running: boolean } = $props();

	const client = new TerminalClient();
</script>

<SectionCard title={m.docker_console_title()} description={m.docker_console_desc()} layout="stack">
	<!-- the action (badge + button) is wide: below the text on phones, beside it from sm up.
	     The header's `:has()` column rule outranks a plain `max-sm:` override, so the cells
	     are placed explicitly instead. -->{#snippet badges()}
		<TerminalStatusBadge {client} />
	{/snippet}
	{#snippet tools()}
		<HeaderIconButton
			label={m.docker_console_reconnect()}
			icon={PlugIcon}
			disabled={!running}
			onclick={() => client.start({ container: id })}
		/>
	{/snippet}

	{#if !running}
		<Notice>{m.docker_console_stopped()}</Notice>
	{:else if client.status === 'exit' && (client.exitCode === 126 || client.exitCode === 127)}
		<Notice tone="warn">{m.docker_console_no_shell()}</Notice>
	{/if}
	<TerminalPanel
		{client}
		container={id}
		controls={false}
		disabled={!running}
		testid="container-console"
		class="h-[50vh]"
	/>
</SectionCard>
