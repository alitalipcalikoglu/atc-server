<script lang="ts">
	// Takes a server into the list: one whose panel is there already with its key, or a new one, on
	// which the panel is installed first.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import { routeAction } from '#lib/action-url.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import SegmentedControl from '#lib/components/app/SegmentedControl.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import InstallFields from '#lib/components/servers/InstallFields.svelte';
	import ServerFields from '#lib/components/servers/ServerFields.svelte';

	let {
		open = $bindable(false),
		onsaved
	}: { open: boolean; onsaved: (data: Record<string, unknown>) => void } = $props();

	type Mode = 'there' | 'new';
	type HostKey = { key: string; fingerprint: string };
	const start = (): { mode: Mode; host: string; hostKey: HostKey | null } => ({
		mode: 'there',
		host: '',
		hostKey: null
	});
	let form = $state(start());
	let jobId = $state<string | null>(null);

	whenOpened(
		() => open,
		() => (form = start())
	);
	const submitLabel = $derived(
		form.mode === 'there'
			? m.servers_add_title()
			: form.hostKey
				? m.servers_install_submit()
				: m.servers_install_next()
	);
	const answered = (data: Record<string, unknown>): void => {
		if (form.mode === 'there') return onsaved(data);
		// the first answer is the key to confirm; the second one started the job
		const shown = data.hostKey as HostKey | undefined;
		if (shown) form.hostKey = shown;
	};
</script>

<FormDialog
	bind:open
	title={m.servers_add_title()}
	description={form.mode === 'there' ? m.servers_add_desc() : m.servers_install_desc()}
	action={routeAction('/servers', form.mode === 'there' ? 'save' : 'install')}
	{submitLabel}
	keepOpen={form.mode === 'new'}
	onsuccess={answered}
	onjob={(id: string) => {
		jobId = id;
		open = false;
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<SegmentedControl
			label={m.servers_add_mode()}
			value={form.mode}
			options={[
				{ value: 'there', label: m.servers_mode_there() },
				{ value: 'new', label: m.servers_mode_new() }
			]}
			onchange={(v: Mode) => (form.mode = v)}
		/>
		{#if form.mode === 'there'}
			<ServerFields {errors} />
		{:else}
			<InstallFields bind:hostKey={form.hostKey} bind:host={form.host} {errors} />
		{/if}
	{/snippet}
</FormDialog>

<JobDialog bind:jobId title={m.servers_install_job({ host: form.host })} />
