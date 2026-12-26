<script lang="ts">
	// "Delete the record even when the server cannot delete the thing itself": the way out of a
	// record whose container, volume or stack can no longer be reached.
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let { id, label, help }: { id: string; label: string; help: string } = $props();
</script>

<div class="flex items-start gap-3">
	<Checkbox {id} name="forget" value="1" class="mt-0.5" />
	<div class="min-w-0">
		<Label for={id}>{label}</Label>
		<Muted>{help}</Muted>
	</div>
</div>
