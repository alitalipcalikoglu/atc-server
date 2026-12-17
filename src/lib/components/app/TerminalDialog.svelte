<script lang="ts">
	// A shell in a dialog, on the page where it is needed: as `user`, in the folder `cwd`.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import TerminalPanel from '#lib/components/app/TerminalPanel.svelte';
	import TerminalStatusBadge from '#lib/components/app/TerminalStatusBadge.svelte';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import { TerminalClient } from '#lib/terminal-client.svelte.js';

	let {
		open = $bindable(false),
		user,
		cwd
	}: { open?: boolean; user: string; cwd: string } = $props();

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
				{m.terminal_dialog_title({ user })}
				<TerminalStatusBadge {client} />
			</Dialog.Title>
			<Dialog.Description>
				<span class="font-mono break-all">{cwd}</span>
				<span class="block">
					{m.terminal_dialog_desc()}
					<a class="underline underline-offset-4" href={href('/terminal')}>{m.nav_terminal()}</a>
				</span>
			</Dialog.Description>
		</Dialog.Header>
		<TerminalPanel {client} {user} {cwd} />
	</Dialog.Content>
</Dialog.Root>
