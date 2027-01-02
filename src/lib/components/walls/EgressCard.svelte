<script lang="ts">
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import EgressForm from '#lib/components/walls/EgressForm.svelte';
	import type { EgressView } from '#lib/egress.js';
	import * as m from '#lib/paraglide/messages.js';

	let { view, action }: { view: EgressView; action: string } = $props();
</script>

<SectionCard title={m.egress_title()} description={m.egress_desc()} layout="stack">
	<EgressForm {view} {action} />
</SectionCard>
