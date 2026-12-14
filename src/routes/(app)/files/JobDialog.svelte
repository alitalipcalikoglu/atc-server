<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { untrack } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormError from '#lib/components/app/FormError.svelte';
	import LogView from '#lib/components/app/LogView.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { LogRow } from '#lib/services.js';
	import { createSseClient } from '#lib/sse-client.svelte.js';

	const MAX_LINES = 2000;
	type JobEnd = { status: 'ok' | 'failed'; error: string | null };

	let { jobId = $bindable(null), title }: { jobId: string | null; title: string } = $props();

	let lines = $state.raw<LogRow[]>([]);
	let end = $state<JobEnd | null>(null);
	let counter = 0;
	const sse = createSseClient();

	$effect(() => {
		const id = jobId;
		if (!id) return;
		untrack(() => {
			end = null;
			lines = [];
		});
		return sse.start(() => `/api/jobs/${id}/stream`, {
			// the server replays every retained line on (re)connect
			onopen: () => (lines = []),
			events: {
				line: (data) => {
					const next = [...lines, { id: counter++, text: JSON.parse(data) as string }];
					lines = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
				},
				end: (data, close) => {
					end = JSON.parse(data) as JobEnd;
					close();
					void invalidateAll();
				}
			}
		});
	});

	const tone = $derived(end === null ? 'info' : end.status === 'ok' ? 'ok' : 'err');
	const text = $derived(
		end === null
			? m.files_job_running()
			: end.status === 'ok'
				? m.files_job_ok()
				: m.files_job_failed()
	);
</script>

<Dialog.Root
	bind:open={
		() => jobId !== null,
		(v) => {
			if (!v) jobId = null;
		}
	}
>
	<Dialog.Content data-testid="job-dialog">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{m.files_job_desc()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid min-w-0 gap-4">
			<div><StatusBadge {tone} {text} /></div>
			{#if end?.status === 'failed'}
				<FormError message={m.files_job_error({ error: end.error ?? '' })} />
			{/if}
			{#if lines.length === 0 && end === null}
				<p class="text-sm text-muted-foreground">{m.files_job_waiting()}</p>
			{/if}
			<LogView rows={lines} follow label={m.files_job_log()} class="h-56" />
			<div class="flex justify-end">
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" class="tap">{m.files_job_close()}</Button>
					{/snippet}
				</Dialog.Close>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
