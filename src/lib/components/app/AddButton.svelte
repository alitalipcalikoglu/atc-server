<script lang="ts">
	// "Ekle" of a record list: the plus icon at the end of the list header, after search and refresh.
	// It opens a dialog or leads to a form, so its label ends with "…".
	import PlusIcon from '@lucide/svelte/icons/plus';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';

	let {
		label,
		href,
		onclick,
		disabled = false,
		testid
	}: {
		label: string;
		href?: string;
		onclick?: () => void;
		disabled?: boolean;
		testid?: string;
	} = $props();
</script>

<HeaderIconButton {label} icon={PlusIcon} {href} {onclick} {disabled} {testid} />
