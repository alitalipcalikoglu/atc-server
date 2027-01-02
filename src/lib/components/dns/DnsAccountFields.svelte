<script lang="ts">
	// The fields of an account at a DNS provider, a new one or one that is there, with the steps that
	// make its token.
	import SecretField from '#lib/components/app/SecretField.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import { DNS_KINDS, DNS_NAMES, type DnsKind } from '#lib/dns-providers.js';
	import type { DnsAccountView } from '#lib/server/dns/types.js';
	import * as m from '#lib/paraglide/messages.js';

	let { account, errors }: { account: DnsAccountView | null; errors: Record<string, string> } =
		$props();

	const HOW: Record<DnsKind, (() => string)[]> = {
		cloudflare: [m.dns_howto_1, m.dns_howto_2, m.dns_howto_3],
		digitalocean: [m.dns_howto_do_1, m.dns_howto_do_2, m.dns_howto_do_3],
		hetzner: [m.dns_howto_hz_1, m.dns_howto_hz_2, m.dns_howto_hz_3]
	};
	const options = DNS_KINDS.map((value) => ({ value, label: DNS_NAMES[value] }));
	let chosen = $state<string>('cloudflare');
	const kind = $derived(account?.kind ?? DNS_KINDS.find((k) => k === chosen) ?? 'cloudflare');
</script>

{#if !account}
	<SelectField
		id="dns-kind"
		name="kind"
		label={m.dns_kind()}
		help={m.dns_kind_help()}
		{options}
		bind:value={chosen}
	/>
{/if}
<TextField
	id="dns-name"
	name="name"
	label={m.dns_name()}
	help={m.dns_name_help({ provider: DNS_NAMES[kind] })}
	error={errors.name}
	value={account?.name ?? ''}
	maxlength={60}
/>
<div class="flex min-w-0 flex-col gap-1 text-sm">
	<p class="font-medium">{m.dns_howto_title()}</p>
	<ol class="list-decimal space-y-1 pl-5 text-muted-foreground">
		{#each HOW[kind] as step (step)}
			<li>{step()}</li>
		{/each}
	</ol>
</div>
<SecretField
	id="dns-token"
	name="token"
	label={m.dns_token({ provider: DNS_NAMES[kind] })}
	help={m.dns_token_help()}
	error={errors.token}
	isSet={account !== null}
	required
/>
