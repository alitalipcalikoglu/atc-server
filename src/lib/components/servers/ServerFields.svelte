<script lang="ts">
	// The fields of a watched server, for adding one and for changing it.
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import SecretField from '#lib/components/app/SecretField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { ServerView } from '#lib/servers.js';

	let { server = null, errors }: { server?: ServerView | null; errors: Record<string, string> } =
		$props();

	// svelte-ignore state_referenced_locally
	let url = $state(server?.url ?? '');
	// svelte-ignore state_referenced_locally
	let insecure = $state(server?.url?.startsWith('http:') ?? false);
	const plain = $derived(/^\s*http:/i.test(url));
</script>

<TextField
	id="server-name"
	name="name"
	label={m.servers_name()}
	value={server?.name ?? ''}
	required
	error={errors.name}
/>
<TextField
	id="server-group"
	name="group"
	label={m.servers_group()}
	help={m.servers_group_help()}
	value={server?.group ?? ''}
	maxlength={40}
	error={errors.group}
/>
<TextField
	id="server-url"
	name="url"
	label={m.servers_url()}
	help={m.servers_url_help()}
	bind:value={url}
	required
	error={errors.url}
/>
{#if plain}
	<CheckboxField
		id="server-insecure"
		name="insecure"
		label={m.servers_insecure()}
		help={m.servers_insecure_help()}
		bind:checked={insecure}
	/>
{/if}
<SecretField
	id="server-key"
	name="key"
	label={m.servers_key()}
	help={m.servers_key_help()}
	isSet={server !== null}
	required
	error={errors.key}
/>
