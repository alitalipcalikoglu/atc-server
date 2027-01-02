<script lang="ts">
	// A database that another server runs now, or may take over by itself: said, with the way back.
	import { act } from '#lib/action-url.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { mayChange } from '#lib/may-change.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		name,
		movedTo,
		guarded
	}: { id: string; name: string; movedTo: string | null; guarded: boolean } = $props();

	let open = $state(false);
	let jobId = $state<string | null>(null);
</script>

{#if movedTo !== null || guarded}
	<Notice
		tone={movedTo === null ? 'info' : 'warn'}
		title={movedTo === null ? m.db_guard_title() : m.db_moved_title()}
		testid="database-place"
	>
		<p>{movedTo === null ? m.db_guard_desc() : m.db_moved_desc({ server: movedTo })}</p>
		{#if mayChange()}
			<Button variant="secondary" class="tap mt-2" onclick={() => (open = true)}>
				{movedTo === null ? m.db_guard_off() : m.db_run_here()}
			</Button>
		{/if}
	</Notice>
{/if}

<FormDialog
	bind:open
	danger
	title={movedTo === null ? m.db_guard_off_title({ name }) : m.db_run_here_title({ name })}
	description={movedTo === null
		? m.db_guard_off_desc()
		: m.db_run_here_desc({ server: movedTo ?? '' })}
	action={act('runHere')}
	fields={{ id }}
	submitLabel={movedTo === null ? m.db_guard_off_submit() : m.db_run_here_submit()}
	onjob={(job: string) => (jobId = job)}
/>
<JobDialog bind:jobId title={m.jobkind_db_update()} />
