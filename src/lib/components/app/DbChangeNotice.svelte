<script lang="ts">
	// Shown before going back to an older release: what the newer ones did to the app's databases, which
	// a rollback leaves as it is, and where the copies taken before them are.
	import Notice from '#lib/components/app/Notice.svelte';
	import type { DbChange } from '#lib/apps.js';
	import { formatDateTime } from '#lib/format.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';

	let { changes }: { changes: readonly { id: number; at: string; change: DbChange }[] } = $props();
	const saved = $derived(changes.some((c) => c.change.dumps.length + c.change.files.length > 0));
</script>

<Notice tone="warn" title={m.apps_rollback_db_title()} testid="rollback-db">
	<p>{saved ? m.apps_rollback_db_saved() : m.apps_rollback_db_unsaved()}</p>
	<ul class="mt-2 flex min-w-0 flex-col gap-2">
		{#each changes as c (c.id)}
			<li class="min-w-0">
				<span class="font-medium">{formatDateTime(c.at)}</span>
				{#if c.change.steps.length > 0}
					<p>{m.apps_rollback_db_steps({ steps: c.change.steps.join(', ') })}</p>
				{/if}
				{#each c.change.dumps as d (d.database)}
					<p>
						<a class="underline" href={href(`/databases/${d.database}`)}>
							{m.apps_rollback_db_dump({ name: d.name })}
						</a>
					</p>
				{/each}
				{#if c.change.folder}
					<p>{m.apps_rollback_db_files({ files: c.change.files.join(', ') })}</p>
					<code class="wrap-anywhere">{c.change.folder}</code>
				{/if}
			</li>
		{/each}
	</ul>
</Notice>
