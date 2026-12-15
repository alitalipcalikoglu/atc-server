<script lang="ts">
	import * as Alert from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TerminalPane from '#lib/components/app/TerminalPane.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import * as m from '#lib/paraglide/messages.js';
	import {
		TerminalClient,
		type TerminalPaneApi,
		type TerminalStatus
	} from '#lib/terminal-client.svelte.js';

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

<Card.Root>
	<!-- the action (badge + button) is wide: below the text on phones, beside it from sm up.
	     The header's `:has()` column rule outranks a plain `max-sm:` override, so the cells
	     are placed explicitly instead. -->
	<Card.Header>
		<Card.Title><h2>{m.docker_console_title()}</h2></Card.Title>
		<Card.Description class="max-sm:col-start-1 max-sm:row-start-2">
			{m.docker_console_desc()}
		</Card.Description>
		<Card.Action class="max-sm:col-start-1 max-sm:row-start-3 max-sm:justify-self-start">
			<div class="flex flex-wrap items-center gap-2">
				<StatusBadge tone={statusTone[client.status]} text={statusText} />
				<Button variant="secondary" class="tap" disabled={!running} onclick={start}>
					{m.docker_console_reconnect()}
				</Button>
			</div>
		</Card.Action>
	</Card.Header>
	<Card.Content class="flex flex-col gap-4">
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
	</Card.Content>
</Card.Root>
