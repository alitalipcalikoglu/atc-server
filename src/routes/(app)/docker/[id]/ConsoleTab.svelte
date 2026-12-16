<script lang="ts">
	import * as Alert from '#lib/components/ui/alert/index.js';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TerminalPane from '#lib/components/app/TerminalPane.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import * as m from '#lib/paraglide/messages.js';
	import {
		TerminalClient,
		type TerminalPaneApi,
		type TerminalStatus
	} from '#lib/terminal-client.svelte.js';
	import PlugIcon from '@lucide/svelte/icons/plug';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';

	let { id, running }: { id: string; running: boolean } = $props();

	let pane: TerminalPaneApi | null = null;
	const client = new TerminalClient((bytes) => pane?.write(bytes));
	const statusTone: Record<TerminalStatus, Tone> = {
		idle: 'muted',
		connecting: 'info',
		open: 'ok',
		closed: 'muted',
		error: 'err',
		exit: 'warn',
		gone: 'warn'
	};
	const statusText = $derived.by(() => {
		switch (client.status) {
			case 'connecting':
				return m.terminal_status_connecting();
			case 'open':
				return m.terminal_status_open();
			case 'error':
				return m.terminal_status_error();
			case 'exit':
				return m.terminal_status_exit({ code: String(client.exitCode ?? 0) });
			default:
				return m.terminal_status_closed();
		}
	});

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
		<StatusBadge tone={statusTone[client.status]} text={statusText} />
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
		<Alert.Root>
			<Alert.Description>{m.docker_console_stopped()}</Alert.Description>
		</Alert.Root>
	{:else if client.status === 'error'}
		<Alert.Root variant="destructive">
			<Alert.Description>
				{m.terminal_error_prefix({ message: client.error ?? '' })}
			</Alert.Description>
		</Alert.Root>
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
