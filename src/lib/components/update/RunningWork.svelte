<script lang="ts">
	// In the windows that restart the panel: what runs now and whether to wait for it.
	import Notice from '#lib/components/app/Notice.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import { jobsTray } from '#lib/jobs-tray.svelte.js';
	import { jobLabel, PANEL_UPDATE_KIND, PANEL_WAIT_KIND } from '#lib/jobs.js';
	import * as m from '#lib/paraglide/messages.js';

	let { id }: { id: string } = $props();

	let wait = $state(true);
	const running = $derived(
		jobsTray.jobs.filter(
			(j) => j.status === 'running' && j.kind !== PANEL_UPDATE_KIND && j.kind !== PANEL_WAIT_KIND
		)
	);
</script>

{#if running.length > 0}
	<Notice tone="warn" title={m.selfupdate_running_work()} testid="update-running-work">
		<ul class="list-disc pl-5">
			{#each running as j (j.id)}
				<li class="break-words">{jobLabel(j.kind)}</li>
			{/each}
		</ul>
	</Notice>
	<SwitchField
		{id}
		name="wait"
		values={['1', '0']}
		label={m.selfupdate_wait()}
		help={wait ? m.selfupdate_wait_help() : m.selfupdate_wait_off_help()}
		bind:checked={wait}
	/>
{/if}
