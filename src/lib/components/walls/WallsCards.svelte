<script lang="ts">
	// What an app may reach: outside the server and among its other services. On the page of an app
	// and of a built image, and in the window of a stack.
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import EgressForm from '#lib/components/walls/EgressForm.svelte';
	import ReachForm from '#lib/components/walls/ReachForm.svelte';
	import { act } from '#lib/action-url.js';
	import type { WallsView } from '#lib/walls.js';
	import * as m from '#lib/paraglide/messages.js';

	let { walls }: { walls: WallsView } = $props();
</script>

<SectionCard title={m.reach_title()} description={m.reach_desc()} layout="stack">
	<ReachForm view={walls.reach} action={act('reach')} />
</SectionCard>
<SectionCard title={m.egress_title()} description={m.egress_desc()} layout="stack">
	<EgressForm view={walls.egress} action={act('egress')} />
</SectionCard>
