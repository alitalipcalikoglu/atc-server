<script lang="ts">
	// In the site delete confirm, with a DNS provider: also remove the records pointing here.
	import SwitchField from '#lib/components/app/SwitchField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let { checked = $bindable(false), id }: { checked?: boolean; id: string } = $props();
</script>

<SwitchField {id} label={m.sites_delete_dns()} help={m.sites_delete_dns_help()} bind:checked />
