<script lang="ts">
	import { toast } from '#lib/toast.js';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';
	import { copyText } from '#lib/clipboard.js';

	/** `text` makes it a labelled button instead of the bare icon. */
	let { value, label, text }: { value: string; label: string; text?: string } = $props();

	async function copy(): Promise<void> {
		try {
			await copyText(value);
			toast.success(m.copy_done({ label }));
		} catch {
			toast.error(m.copy_failed());
		}
	}
</script>

<Button
	type="button"
	variant="outline"
	size={text ? 'default' : 'icon'}
	class="tap"
	aria-label={text ? undefined : m.copy_label({ label })}
	title={m.copy_label({ label })}
	onclick={copy}
>
	<CopyIcon />{#if text}{text}{/if}
</Button>
