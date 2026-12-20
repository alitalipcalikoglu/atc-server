<script lang="ts">
	// The terminal window: opened from the menu it goes on with the newest shell left open, opened
	// for a folder it starts a new one there as `user`.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import TerminalStatusBadge from '#lib/components/app/TerminalStatusBadge.svelte';
	import type { TerminalList } from '#lib/terminal-list.js';
	import TerminalWorkspace from './TerminalWorkspace.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient } from '#lib/terminal-client.svelte.js';

	let {
		open = $bindable(false),
		list,
		user,
		cwd
	}: {
		open?: boolean;
		/** The open shells and the accounts, as they were when the window was asked for. */
		list: TerminalList;
		user?: string;
		cwd?: string;
	} = $props();

	const client = new TerminalClient();
</script>

<Dialog.Root bind:open>
	<!-- Escape belongs to the programs in the shell, and a click beside it must not end the work -->
	<Dialog.Content
		size="lg"
		phoneFull
		escapeKeydownBehavior="ignore"
		interactOutsideBehavior="ignore"
		data-testid="terminal-dialog"
	>
		<Dialog.Header>
			<Dialog.Title class="flex flex-wrap items-center gap-2">
				{m.nav_terminal()}
				<TerminalStatusBadge {client} />
			</Dialog.Title>
			<Dialog.Description class="break-words">
				{cwd ? m.terminal_cwd_desc({ path: cwd }) : m.terminal_desc()}
			</Dialog.Description>
		</Dialog.Header>
		<TerminalWorkspace {client} first={list} as={user} {cwd} />
	</Dialog.Content>
</Dialog.Root>
