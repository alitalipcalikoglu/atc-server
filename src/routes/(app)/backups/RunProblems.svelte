<script lang="ts">
	// Why a backup did not end clean: each part that has a problem, what it means and what to do.
	import DialogLoading from '#lib/components/app/DialogLoading.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import type { Replies } from '#lib/api-replies.js';
	import type { RunProblem, RunProblemCode } from '#lib/backups.js';
	import { OnOpen } from '#lib/on-open.svelte.js';
	import * as m from '#lib/paraglide/messages.js';

	let { runId }: { runId: number } = $props();
	// svelte-ignore state_referenced_locally
	const asked = new OnOpen<Replies['backups/problems']>(`/api/backups/runs/${runId}/problems`);
	$effect(() => void asked.load());

	type Words = { title: (p: { name: string }) => string; text: () => string };
	const words: Record<RunProblemCode, Words> = {
		unread: { title: m.backup_problem_unread, text: m.backup_problem_unread_text },
		liveCopy: { title: m.backup_problem_live, text: m.backup_problem_live_text },
		dumpNotes: { title: m.backup_problem_dump, text: m.backup_problem_dump_text },
		partFailed: { title: m.backup_problem_failed, text: m.backup_problem_failed_text },
		notStopped: { title: m.backup_problem_not_stopped, text: m.backup_problem_not_stopped_text },
		databaseBusy: { title: m.backup_problem_busy, text: m.backup_problem_busy_text },
		databaseWaits: { title: m.backup_problem_waits, text: m.backup_problem_waits_text },
		notStarted: { title: m.backup_problem_not_started, text: m.backup_problem_not_started_text },
		stopTooLong: { title: m.backup_problem_too_long, text: m.backup_problem_too_long_text },
		settings: { title: m.backup_problem_settings, text: m.backup_problem_settings_text },
		notCovered: { title: m.backup_problem_not_covered, text: m.backup_problem_not_covered_text },
		docker: { title: m.backup_problem_docker, text: m.backup_problem_docker_text },
		volume: { title: m.backup_problem_volume, text: m.backup_problem_volume_text },
		upload: { title: m.backup_problem_upload, text: m.backup_problem_upload_text },
		image: { title: m.backup_problem_image, text: m.backup_problem_image_text },
		notEvery: { title: m.backup_problem_not_every, text: m.backup_problem_not_every_text },
		unseen: { title: m.backup_problem_unseen, text: m.backup_problem_unseen_text },
		gapsUnread: { title: m.backup_problem_gaps_unread, text: m.backup_problem_gaps_unread_text },
		kindsUnread: { title: m.backup_problem_kinds_unread, text: m.backup_problem_kinds_unread_text },
		partsList: { title: m.backup_problem_parts_list, text: m.backup_problem_parts_list_text }
	};
	const nameOf = (p: RunProblem): string => (p.name === 'files' ? m.backup_kind_files() : p.name);
</script>

{#if asked.value}
	<div class="flex min-w-0 flex-col gap-3" data-testid="run-problems">
		{#each asked.value.problems as p, i (i)}
			<Notice tone={p.failed ? 'err' : 'warn'} title={words[p.code].title({ name: nameOf(p) })}>
				<div class="flex min-w-0 flex-col gap-2">
					<p>{words[p.code].text()}</p>
					{#each p.detail as line, n (n)}
						<code class="text-sm break-words text-foreground">{line}</code>
					{/each}
				</div>
			</Notice>
		{/each}
	</div>
{:else}
	<DialogLoading failed={asked.failed} />
{/if}
