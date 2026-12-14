<script lang="ts">
	import { toast } from 'svelte-sonner';
	import CopyIcon from '@lucide/svelte/icons/copy';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as m from '#lib/paraglide/messages.js';

	let { value, label }: { value: string; label: string } = $props();

	async function copy(): Promise<void> {
		try {
			await navigator.clipboard.writeText(value);
			toast.success(m.copy_done({ label }));
		} catch {
			toast.error(m.copy_failed());
		}
	}
</script>

<Button
	type="button"
	variant="outline"
	size="icon"
	class="tap"
	aria-label={m.copy_label({ label })}
	onclick={copy}
>
	<CopyIcon />
</Button>
