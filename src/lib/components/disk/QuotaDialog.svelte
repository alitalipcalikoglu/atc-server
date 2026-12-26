<script lang="ts">
	// Turning disk limits on without leaving the app form: Server › Disks' quota card in a dialog.
	import ViewDialog from '#lib/components/app/ViewDialog.svelte';
	import QuotaCard from '#lib/components/disk/QuotaCard.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { QuotaStatus } from '#lib/server/host/disk-quota.js';

	let { open = $bindable(false), quota }: { open?: boolean; quota: QuotaStatus } = $props();
</script>

<ViewDialog bind:open title={m.server_quota_title()} testid="quota-dialog">
	<div class="flex min-w-0 flex-col gap-section">
		<QuotaCard {quota} />
	</div>
</ViewDialog>
