<script lang="ts">
	// A job's window. When the job ends the page's data is read again, by the job's log
	// (`live.jobsEnded`): a job always changes something on the server.
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import JobLog from '#lib/components/app/JobLog.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		jobId = $bindable(null),
		title,
		onend,
		leads = true
	}: {
		jobId: string | null;
		title: string;
		/** Called once when the job ends, before the dialog is closed. */
		onend?: (ok: boolean, result: unknown) => void;
		/** False where something else is shown once the window is closed, a password for example. */
		leads?: boolean;
	} = $props();
</script>

<Dialog.Root
	bind:open={
		() => jobId !== null,
		(v) => {
			if (!v) jobId = null;
		}
	}
>
	<Dialog.Content data-testid="job-dialog" size="md" phoneFull>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{m.job_desc()}</Dialog.Description>
		</Dialog.Header>
		{#if jobId}
			<JobLog {jobId} {onend} onleave={leads ? () => (jobId = null) : undefined}>
				{#snippet buttons()}
					<Dialog.Close>
						{#snippet child({ props })}
							<Button {...props} variant="secondary" class="tap">{m.job_close()}</Button>
						{/snippet}
					</Dialog.Close>
				{/snippet}
			</JobLog>
		{/if}
	</Dialog.Content>
</Dialog.Root>
