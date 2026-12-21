<script lang="ts">
	// How an address redirects: plain HTTP to HTTPS, and the www or bare name to the other. The same
	// fields for a site (its redirects window) and for the panel's own address.
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { CANONICAL_CHOICES, type Canonical } from '#lib/site-rules.js';

	let {
		idPrefix,
		domain,
		canonical = $bindable(),
		https = $bindable(),
		showHttps,
		note,
		error
	}: {
		idPrefix: string;
		/** A name of the address, for the example under the choice. */
		domain: string;
		canonical: Canonical;
		https: boolean;
		/** Only an address served over HTTPS has something to redirect to. */
		showHttps: boolean;
		/** Added to the example: what else the choice needs. */
		note?: string;
		error?: string;
	} = $props();

	const bare = $derived(domain.replace(/^www\./, '') || 'example.com');
	const options = CANONICAL_CHOICES.map((c) => ({
		value: c,
		label:
			c === 'none'
				? m.siterules_canonical_option_none()
				: c === 'www'
					? m.siterules_canonical_option_www()
					: m.siterules_canonical_option_apex()
	}));
	// the short options fit the field; what the chosen one does, with these names, goes under it
	const example = $derived(
		canonical === 'www'
			? m.siterules_canonical_example({ from: bare, to: `www.${bare}` })
			: canonical === 'apex'
				? m.siterules_canonical_example({ from: `www.${bare}`, to: bare })
				: m.siterules_canonical_none_help()
	);
</script>

{#if showHttps}
	<SwitchRow
		id="{idPrefix}-https"
		name="https"
		values={['1', '0']}
		label={m.redirect_https_label()}
		description={m.redirect_https_help()}
		bind:checked={https}
	/>
{/if}
<SelectField
	id="{idPrefix}-canonical"
	name="canonical"
	label={m.siterules_canonical_label()}
	{options}
	help={note && canonical !== 'none' ? `${example} ${note}` : example}
	{error}
	bind:value={canonical}
/>
