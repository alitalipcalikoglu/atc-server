<script lang="ts">
	// The address of a store app: its domain, HTTPS, and pointing the domain here with a DNS
	// provider. The same fields when it is installed and when it gets its address later.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		value = '',
		https = false,
		httpsRequired = false,
		required = false,
		dnsReady = false,
		error
	}: {
		value?: string;
		https?: boolean;
		httpsRequired?: boolean;
		required?: boolean;
		dnsReady?: boolean;
		error?: string;
	} = $props();
	// with a DNS provider: the domain is pointed at this server, as in the new site window
	let dns = $state(true);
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
		<div class="flex shrink-0 items-center gap-2">
			<Checkbox id="store-https" name="https" value="on" checked={https || httpsRequired} />
			<Label for="store-https">{m.store_https()}</Label>
		</div>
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
