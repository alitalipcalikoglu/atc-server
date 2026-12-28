<script lang="ts">
	// A device's WireGuard file, shown once after it was made or got new keys: a QR code for the
	// phone apps, the file for the desktop apps. The private key is in it and is not kept.
	import DownloadIcon from '@lucide/svelte/icons/download';
	import { Button } from '#lib/components/ui/button/index.js';
	import CopyButton from '#lib/components/app/CopyButton.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import QrCode from '#lib/components/app/QrCode.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { saveText } from '#lib/save-text.js';
	import type { VpnDeviceFile } from '#lib/vpn.js';

	let { file }: { file: VpnDeviceFile } = $props();
</script>

<div class="flex min-w-0 flex-col gap-4" data-testid="vpn-device-file">
	<Notice tone="warn" title={m.vpn_file_once_title()}>{m.vpn_file_once_desc()}</Notice>
	<QrCode svg={file.qrSvg} label={m.vpn_file_qr({ name: file.name })} testid="vpn-qr" />
	<Muted>{m.vpn_file_qr_help()}</Muted>
	<div class="flex flex-wrap items-center gap-2">
		<Button class="tap" onclick={() => saveText(file.fileName, file.conf)}>
			<DownloadIcon />{m.vpn_file_download({ file: file.fileName })}
		</Button>
		<CopyButton value={file.conf} label={m.vpn_file_copy()} />
	</div>
	<pre
		class="max-h-60 min-w-0 overflow-auto rounded-md border bg-muted p-3 font-mono text-sm wrap-anywhere whitespace-pre-wrap"
		data-testid="vpn-conf">{file.conf}</pre>
</div>
