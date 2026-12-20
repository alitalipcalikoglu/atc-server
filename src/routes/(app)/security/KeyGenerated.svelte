<script lang="ts">
	// What to do with a key the panel made: download the private half (once) and use it.
	import { page } from '$app/state';
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { Button } from '#lib/components/ui/button/index.js';
	import CommandBlock from '#lib/components/app/CommandBlock.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { saveText } from '#lib/save-text.js';
	import { sshConnectCommand } from '#lib/security.js';

	let {
		user,
		port,
		fileName,
		privateKey
	}: { user: string; port: number | null; fileName: string; privateKey: string } = $props();

	const unixFile = $derived(`~/.ssh/${fileName}`);
	const windowsFile = $derived(`$env:USERPROFILE\\.ssh\\${fileName}`);
</script>

<div class="flex min-w-0 flex-col gap-4" data-testid="key-generated">
	<Notice tone="warn" title={m.security_key_generated_title()}>
		{m.security_key_generated_desc()}
	</Notice>
	<div>
		<Button class="tap" onclick={() => saveText(fileName, privateKey)}>
			<DownloadIcon />{m.security_key_download()}
		</Button>
	</div>
	<ol class="flex min-w-0 flex-col gap-3 text-sm">
		<li class="flex min-w-0 flex-col gap-2">
			<span>{m.security_key_save_step()}</span>
			<Muted>{m.security_key_save_unix()}</Muted>
			<CommandBlock
				command={`mv ~/Downloads/${fileName} ${unixFile} && chmod 600 ${unixFile}`}
				label={m.security_key_save_label()}
			/>
			<Muted>{m.security_key_howto_windows()}</Muted>
			<CommandBlock
				command={`Move-Item $env:USERPROFILE\\Downloads\\${fileName} ${windowsFile}`}
				label={m.security_key_save_label()}
			/>
		</li>
		<li class="flex min-w-0 flex-col gap-2">
			<span>{m.security_key_passphrase_step()}</span>
			<Muted>{m.security_key_howto_unix()}</Muted>
			<CommandBlock
				command={`ssh-keygen -p -f ${unixFile}`}
				label={m.security_key_passphrase_label()}
			/>
			<Muted>{m.security_key_howto_windows()}</Muted>
			<CommandBlock
				command={`ssh-keygen -p -f ${windowsFile}`}
				label={m.security_key_passphrase_label()}
			/>
		</li>
		<li class="flex min-w-0 flex-col gap-2">
			<span>{m.security_key_connect_step()}</span>
			<Muted>{m.security_key_howto_unix()}</Muted>
			<CommandBlock
				command={sshConnectCommand(user, page.url.hostname, port, unixFile)}
				label={m.security_key_howto_connect_label()}
			/>
			<Muted>{m.security_key_howto_windows()}</Muted>
			<CommandBlock
				command={sshConnectCommand(user, page.url.hostname, port, windowsFile)}
				label={m.security_key_howto_connect_label()}
			/>
		</li>
	</ol>
</div>
