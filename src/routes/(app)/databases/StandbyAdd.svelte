<script lang="ts">
	// Chooses a database of another server to keep a copy of. Its server is asked which it has.
	import { act } from '#lib/action-url.js';
	import type { Replies } from '#lib/api-replies.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import type { OfferedDatabase } from '#lib/databases.js';
	import { getJson } from '#lib/get-json.js';
	import { Latest } from '#lib/latest.js';
	import * as m from '#lib/paraglide/messages.js';
	import { whenOpened } from '#lib/when-opened.svelte.js';

	let {
		open = $bindable(false),
		servers,
		onjob
	}: {
		open: boolean;
		servers: { value: string; label: string }[];
		onjob: (id: string) => void;
	} = $props();

	let server = $state('');
	let database = $state('');
	let offered = $state.raw<OfferedDatabase[] | null>(null);
	let problem = $state<string | null>(null);
	const asked = new Latest();

	async function load(): Promise<void> {
		database = '';
		if (!server) return;
		const url = `/api/databases/offered?server=${server}`;
		try {
			const got = await asked.run((signal) =>
				getJson<Replies['databases/offered']>(url, { signal })
			);
			if (!got) return;
			problem = 'error' in got.value ? got.value.error : null;
			offered = 'databases' in got.value ? got.value.databases : null;
			database = offered?.find((d) => d.ready)?.id ?? '';
		} catch {
			problem = m.dialog_load_failed();
			offered = null;
		}
	}
	whenOpened(
		() => open,
		() => {
			server = servers.length === 1 ? (servers[0]?.value ?? '') : '';
			offered = null;
			problem = null;
			void load();
		},
		() => asked.cancel()
	);
	const ready = $derived((offered ?? []).filter((d) => d.ready));
</script>

<FormDialog
	bind:open
	title={m.standby_add_title()}
	description={m.standby_add_desc()}
	action={act('standbyAdd')}
	submitLabel={m.standby_add_submit()}
	disabled={database === ''}
	{onjob}
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="standby-server"
			name="server"
			placeholder={m.standby_choose()}
			label={m.standby_server()}
			help={m.standby_server_help()}
			options={servers}
			bind:value={
				() => server,
				(v) => {
					server = v;
					void load();
				}
			}
			error={errors.server}
		/>
		<SelectField
			id="standby-database"
			name="database"
			placeholder={m.standby_choose()}
			label={m.standby_database()}
			options={[...ready.map((d) => ({ value: d.id, label: `${d.name} (${d.image})` }))]}
			bind:value={database}
			error={errors.database}
		/>
		{#if problem}
			<Notice tone="err">{problem}</Notice>
		{:else if offered && ready.length === 0}
			<Notice tone="warn" testid="standby-none">{m.standby_none_ready()}</Notice>
		{/if}
		<Muted>{m.standby_add_note()}</Muted>
	{/snippet}
</FormDialog>
