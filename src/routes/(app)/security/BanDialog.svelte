<script lang="ts">
	// Shuts an address out by hand.
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { untrack } from 'svelte';
	import { toast } from '#lib/toast.js';
	import { act } from '#lib/action-url.js';
	import type { JailView } from '#lib/security.js';

	let {
		open = $bindable(false),
		jails
	}: {
		open?: boolean;
		jails: readonly JailView[];
	} = $props();

	let banIp = $state('');
	let banJail = $state(untrack(() => jails[0]?.name ?? ''));
</script>

<FormDialog
	bind:open
	title={m.security_ban_title()}
	description={m.security_ban_desc()}
	action={act('ban')}
	fields={{ unban: 'false' }}
	submitLabel={m.security_ban_submit()}
	onsuccess={() => toast.success(m.security_ban_done({ ip: banIp }))}
>
	{#snippet children(errors: Record<string, string>)}
		<TextField
			id="ban-ip"
			name="ip"
			label={m.security_field_ip()}
			help={m.security_field_ip_help()}
			error={errors.ip}
			bind:value={banIp}
			required
		/>
		{#if jails.length > 1}
			<SelectField
				id="ban-jail"
				name="jail"
				label={m.security_field_jail()}
				options={jails.map((j) => ({ value: j.name, label: j.name }))}
				bind:value={banJail}
				error={errors.jail}
			/>
		{:else}
			<input type="hidden" name="jail" value={banJail} />
		{/if}
	{/snippet}
</FormDialog>
