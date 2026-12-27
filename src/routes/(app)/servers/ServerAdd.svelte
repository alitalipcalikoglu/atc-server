<script lang="ts">
	// Takes a server into the list: one whose panel is there already with its key, or a new one, on
	// which the panel is installed first.
	import { act } from '#lib/action-url.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import InstallFields from './InstallFields.svelte';
	import ServerFields from './ServerFields.svelte';

	let {
		open = $bindable(false),
		onsaved
	}: { open: boolean; onsaved: (data: Record<string, unknown>) => void } = $props();

	type Mode = 'there' | 'new';
	let mode = $state<Mode>('there');
	let host = $state('');
	let hostKey = $state<{ key: string; fingerprint: string } | null>(null);
	let jobId = $state<string | null>(null);

	$effect(() => {
		if (!open) return;
		mode = 'there';
		host = '';
		hostKey = null;
	});
	const submitLabel = $derived(
		mode === 'there'
			? m.servers_add_title()
			: hostKey
				? m.servers_install_submit()
				: m.servers_install_next()
	);
	const answered = (data: Record<string, unknown>): void => {
		if (mode === 'there') return onsaved(data);
		// the first answer is the key to confirm; the second one started the job
		const shown = data.hostKey as typeof hostKey | undefined;
		if (shown) hostKey = shown;
	};
</script>

<FormDialog
	bind:open
	title={m.servers_add_title()}
	description={mode === 'there' ? m.servers_add_desc() : m.servers_install_desc()}
	action={act(mode === 'there' ? 'save' : 'install')}
	{submitLabel}
	keepOpen={mode === 'new'}
	onsuccess={answered}
	onjob={(id: string) => {
		jobId = id;
		open = false;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<SegmentedControl
			label={m.servers_add_mode()}
			value={mode}
			options={[
				{ value: 'there', label: m.servers_mode_there() },
				{ value: 'new', label: m.servers_mode_new() }
			]}
			onchange={(v: Mode) => (mode = v)}
		/>
		{#if mode === 'there'}
			<ServerFields {errors} />
		{:else}
			<InstallFields bind:hostKey bind:host {errors} />
		{/if}
	{/snippet}
</FormDialog>

<JobDialog bind:jobId title={m.servers_install_job({ host })} />
