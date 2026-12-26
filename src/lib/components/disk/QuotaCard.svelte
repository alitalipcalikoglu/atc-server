<script lang="ts">
	// The user quota that per-app disk limits need: Server › Disks, and the app form's dialog when it
	// is off. Off → one confirmed job turns it on (posts to /server); unsupported → why, in words.
	import { routeAction } from '#lib/action-url.js';
	import type { QuotaStatus } from '#lib/server/host/disk-quota.js';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { quota }: { quota: QuotaStatus } = $props();
	let jobId = $state<string | null>(null);

	const why = $derived(
		quota.reason === 'container'
			? m.apps_error_disk_limit_container()
			: quota.reason === 'xfs'
				? m.apps_error_disk_limit_xfs()
				: m.apps_error_disk_limit_fstype({ fstype: quota.fstype })
	);
</script>

<SectionCard
	title={m.server_quota_title()}
	description={m.server_quota_desc({ mount: quota.mount })}
	layout="stack"
	data-testid="quota-card"
>
	<div>
		<StatusBadge
			tone={quota.state === 'on' ? 'ok' : quota.state === 'off' ? 'muted' : 'warn'}
			text={quota.state === 'on'
				? m.server_quota_on()
				: quota.state === 'off'
					? m.server_quota_off()
					: m.server_quota_unsupported()}
		/>
	</div>
	{#if quota.state === 'unsupported'}
		<Muted>{why}</Muted>
	{:else if quota.state === 'on'}
		<Muted>{m.server_quota_on_help()}</Muted>
	{:else}
		<Muted>{m.server_quota_off_help()}</Muted>
		<div>
			<ConfirmForm
				action={routeAction('/server', 'quotaEnable')}
				label={m.server_quota_enable()}
				title={m.server_quota_enable_title()}
				description={m.server_quota_enable_desc({ mount: quota.mount })}
				confirmLabel={m.server_quota_enable_submit()}
				done={(data) => {
					const id = (data as { jobId?: unknown } | undefined)?.jobId;
					jobId = typeof id === 'string' ? id : null;
				}}
			/>
		</div>
	{/if}
</SectionCard>
<JobDialog bind:jobId title={m.server_quota_job_title()} />
