<script lang="ts">
	// The address of a store app: its domain, HTTPS, and pointing the domain here with a DNS
	// provider. The same fields when it is installed and when it gets its address later.
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import type { StoreItem } from '#lib/store.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		value = '',
		https = false,
		httpsRequired = false,
		required = false,
		dnsReady = false,
		unclaimed = null,
		error
	}: {
		value?: string;
		https?: boolean;
		httpsRequired?: boolean;
		required?: boolean;
		dnsReady?: boolean;
		/** Whoever comes first can take the app over: its site opens to the administrator alone. */
		unclaimed?: StoreItem['unclaimed'];
		error?: string;
	} = $props();
	// with a DNS provider: the domain is pointed at this server, as in the new site window
	let dns = $state(true);
	let gate = $state(true);
</script>

<TextField
	id="store-domain"
	name="domain"
	{value}
	label={m.store_domain()}
	help={httpsRequired
		? m.store_domain_help_https()
		: required
			? m.store_domain_help_required()
			: m.store_domain_help()}
	{required}
	placeholder={m.store_domain_placeholder()}
	maxlength={253}
	{error}
>
	{#snippet action()}
		<CheckboxField
			id="store-https"
			name="https"
			value="on"
			label={m.store_https()}
			checked={https || httpsRequired}
		/>
	{/snippet}
</TextField>
{#if dnsReady}
	<SwitchField
		id="store-dns"
		name="dns"
		values={['1', '0']}
		label={m.sites_field_dns()}
		bind:checked={dns}
	/>
{/if}
{#if unclaimed}
	<SwitchField
		id="store-gate"
		name="gate"
		values={['1', '0']}
		label={m.store_gate()}
		help={unclaimed === 'first' ? m.store_gate_help_first() : m.store_gate_help_always()}
		bind:checked={gate}
	/>
{/if}
