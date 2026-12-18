<script lang="ts">
	// How to make an SSH key on one's own computer and what to paste: shown in the add-key dialog.
	import { page } from '$app/state';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { user, port }: { user: string; port: number } = $props();

	const connect = $derived(`ssh ${port === 22 ? '' : `-p ${port} `}${user}@${page.url.hostname}`);
</script>

<ol class="flex min-w-0 list-decimal flex-col gap-3 pl-5 text-sm" data-testid="key-howto">
	<li class="flex min-w-0 flex-col gap-2">
		<span>{m.security_key_howto_make()}</span>
		<CommandBlock command="ssh-keygen -t ed25519" label={m.security_key_howto_make_label()} />
		<Muted>{m.security_key_howto_make_note()}</Muted>
	</li>
	<li class="flex min-w-0 flex-col gap-2">
		<span>{m.security_key_howto_show()}</span>
		<Muted>{m.security_key_howto_unix()}</Muted>
		<CommandBlock command="cat ~/.ssh/id_ed25519.pub" label={m.security_key_howto_show_label()} />
		<Muted>{m.security_key_howto_windows()}</Muted>
		<CommandBlock
			command="Get-Content $env:USERPROFILE\.ssh\id_ed25519.pub"
			label={m.security_key_howto_show_label()}
		/>
	</li>
	<li class="flex min-w-0 flex-col gap-2">
		<span>{m.security_key_howto_paste()}</span>
	</li>
	<li class="flex min-w-0 flex-col gap-2">
		<span>{m.security_key_howto_connect()}</span>
		<CommandBlock command={connect} label={m.security_key_howto_connect_label()} />
	</li>
</ol>
