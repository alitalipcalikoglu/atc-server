<script lang="ts">
	// "Delete the record even when the server cannot delete the thing itself": the way out of a
	// record whose container, volume or stack can no longer be reached.
	import CheckboxField from '#lib/components/app/CheckboxField.svelte';

	let { id, label, help }: { id: string; label: string; help: string } = $props();
</script>

<CheckboxField {id} name="forget" {label} {help} />
