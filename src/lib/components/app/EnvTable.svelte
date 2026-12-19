<script lang="ts">
	// Environment variables as a two-column list; values whose name looks secret stay dotted until
	// the owner of the `reveal` switch turns it on. A container's settings and an app's running process.
	import ListIcon from '@lucide/svelte/icons/list';
	import RecordTable from '#lib/components/app/RecordTable.svelte';
	import * as m from '#lib/paraglide/messages.js';

	type EnvVar = { key: string; value: string; secret: boolean };

	let {
		label,
		testid,
		env,
		reveal,
		empty,
		query = ''
	}: {
		label: string;
		testid?: string;
		env: readonly EnvVar[];
		reveal: boolean;
		empty: { title: string; description: string };
		/** Text of a `SearchField` above the list: names and values that contain it stay. */
		query?: string;
	} = $props();
</script>

<RecordTable
	{label}
	{testid}
	items={env}
	{query}
	match={(e: EnvVar) => [e.key, e.secret && !reveal ? '' : e.value]}
	empty={{ icon: ListIcon, ...empty }}
	rowKey={(e: EnvVar) => e.key}
	row={(e: EnvVar) => ({ 'data-env-key': e.key })}
	columns={[
		{ label: m.docker_col_env_key(), mono: true, text: (e: EnvVar) => e.key },
		{
			label: m.docker_col_env_value(),
			mono: true,
			text: (e: EnvVar) => (e.secret && !reveal ? '••••••••' : e.value)
		}
	]}
/>
