<script lang="ts">
	// The terminal, wherever it is shown: the Terminal page, a dialog, a container's console. The
	// parent says what to open; connecting, messages and the page's security policy are handled here.
	import Notice from '#lib/components/app/Notice.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import ConfirmButton from '#lib/components/app/ConfirmButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TerminalPane from '#lib/components/app/TerminalPane.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { TerminalClient, TerminalPaneApi } from '#lib/terminal-client.svelte.js';

	let {
		client,
		user = $bindable(),
		users,
		cwd,
		container,
		resume,
		controls = true,
		disabled = false,
		onclosed,
		testid,
		class: className
	}: {
		/** Owned by the parent, which shows its state (`TerminalStatusBadge`) where it fits. */
		client: TerminalClient;
		/** The account a new shell runs as; root when left out. */
		user?: string;
		/** Accounts to choose from; without them `user` is fixed. */
		users?: readonly string[];
		/** The folder a new shell starts in; the account's home when left out. */
		cwd?: string;
		/** A shell inside this container instead of one on the server. */
		container?: string;
		/** Continue this shell at first instead of opening a new one. */
		resume?: string;
		/** The "new session" and "close session" buttons. */
		controls?: boolean;
		/** Nothing is opened (a stopped container). */
		disabled?: boolean;
		onclosed?: () => void;
		testid?: string;
		class?: string;
	} = $props();

	const options = $derived(users?.map((u) => ({ value: u, label: u })) ?? []);
	const start = (id?: string) => client.start({ user, cwd, container }, id);
</script>

{#if client.status === 'error'}
	<Notice tone="err">
		{client.error ? m.terminal_error_prefix({ message: client.error }) : m.terminal_error_connect()}
	</Notice>
{:else if client.status === 'gone'}
	<Notice>{m.terminal_gone()}</Notice>
{:else if client.status === 'moved'}
	<Notice>{m.terminal_moved()}</Notice>
{/if}

{#if controls}
	<div class="flex min-w-0 flex-col gap-1.5">
		<div class="flex min-w-0 flex-wrap items-end gap-3">
			{#if users && user !== undefined}
				<div class="w-full max-w-xs">
					<SelectField
						id="terminal-user"
						name="user"
						label={m.terminal_user_label()}
						{options}
						bind:value={user}
					/>
				</div>
			{/if}
			<div class="flex flex-wrap items-center gap-2">
				<Button
					variant={client.active ? 'secondary' : 'default'}
					class="tap"
					{disabled}
					onclick={() => start()}
				>
					{m.terminal_new()}
				</Button>
				{#if client.active}
					<ConfirmButton
						label={m.terminal_close()}
						title={m.terminal_close_title()}
						description={m.terminal_close_desc()}
						confirmLabel={m.terminal_close_confirm()}
						onconfirm={() => {
							client.close();
							onclosed?.();
						}}
					/>
				{/if}
			</div>
		</div>
		{#if users}<Muted>{m.terminal_user_help()}</Muted>{/if}
	</div>
{/if}

<TerminalPane
	{client}
	{testid}
	class={className}
	onready={(pane: TerminalPaneApi) => {
		client.pane = pane;
		// the shell to continue may have ended since the page listed it: then a new one opens
		if (!disabled) client.start({ user, cwd, container }, resume, true);
	}}
/>
