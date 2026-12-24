<script lang="ts">
	// Docker not installed or not running: the card that says so, the install confirm and the
	// install job. The Docker page and the Databases page (which needs Docker) show this one part;
	// the install posts to the Docker page.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import InstallCard from '#lib/components/docker/InstallCard.svelte';
	import { routeAction } from '#lib/action-url.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		installed,
		ready
	}: {
		/** null: Docker was not heard from; no card then, the page says what was not read. */
		installed: boolean | null;
		ready: boolean;
	} = $props();

	let confirmOpen = $state(false);
	let jobId = $state<string | null>(null);
</script>

<!-- the dialogs stay mounted when Docker becomes ready: the install job is still on screen -->
{#if ready || installed === null}
	<!-- nothing to set up, or nothing known -->
{:else if installed}
	<InstallCard stopped />
{:else}
	<InstallCard onopen={() => (confirmOpen = true)} />
{/if}
<FormDialog
	bind:open={confirmOpen}
	title={m.docker_install_confirm_title()}
	description={m.docker_install_confirm_desc()}
	action={routeAction('/docker', 'install')}
	submitLabel={m.docker_install_submit()}
	onsuccess={(data: Record<string, unknown>) => (jobId = String(data.jobId))}
/>
<JobDialog bind:jobId title={m.docker_job_install()} />
