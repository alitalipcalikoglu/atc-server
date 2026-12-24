<script lang="ts">
	// Connection state of a terminal, the same on the terminal page and in a container console.
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import type { Tone } from '#lib/components/app/tone.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { TerminalClient, TerminalStatus } from '#lib/terminal-client.svelte.js';

	let { client }: { client: TerminalClient } = $props();

	const tones: Record<TerminalStatus, Tone> = {
		idle: 'muted',
		connecting: 'info',
		open: 'ok',
		closed: 'muted',
		error: 'err',
		exit: 'warn',
		gone: 'warn',
		moved: 'muted'
	};
	const text = $derived.by(() => {
		switch (client.status) {
			case 'connecting':
				return m.terminal_status_connecting();
			case 'open':
				return m.terminal_status_open();
			case 'error':
				return m.terminal_status_error();
			case 'exit':
				return m.terminal_status_exit({ code: String(client.exitCode ?? 0) });
			case 'moved':
				return m.terminal_session_elsewhere();
			default:
				return m.terminal_status_closed();
		}
	});
</script>

<StatusBadge tone={tones[client.status]} {text} />
