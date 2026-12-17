<script lang="ts">
	import TerminalPane from '#lib/components/app/TerminalPane.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient, type TerminalPaneApi } from '#lib/terminal-client.svelte.js';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import TerminalStatusBadge from '#lib/components/app/TerminalStatusBadge.svelte';

	let { id, running }: { id: string; running: boolean } = $props();

	let pane: TerminalPaneApi | null = null;
	const client = new TerminalClient((bytes) => pane?.write(bytes));

	function start(): void {
		if (!pane) return;
		pane.reset();
		client.connect(pane.size(), undefined, { container: id });
		pane.focus();
	}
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
			onclick={start}
		/>
	{/snippet}

	{#if !running}
		<Notice>{m.docker_console_stopped()}</Notice>
	{:else if client.status === 'error'}
		<Notice tone="err">
			{m.terminal_error_prefix({ message: client.error ?? '' })}
		</Notice>
	{/if}
	<TerminalPane
		{client}
		testid="container-console"
		class="h-[50vh]"
		onready={(api: TerminalPaneApi) => {
			pane = api;
			if (running) start();
		}}
	/>
</SectionCard>
