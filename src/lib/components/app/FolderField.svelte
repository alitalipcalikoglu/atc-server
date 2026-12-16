<script lang="ts">
	// A destination folder: read-only, so a path is never half typed. A click, Enter or the folder
	// button opens the picker (the disk first, then a folder on it), which writes the full path.
	import FolderSearchIcon from '@lucide/svelte/icons/folder-search';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import PathPickerDialog from '#lib/components/app/PathPickerDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		name,
		label,
		help,
		error,
		value,
		onpick
	}: {
		id: string;
		name: string;
		label: string;
		help: string;
		error?: string;
		value: string;
		onpick: (path: string) => void;
	} = $props();

	let open = $state(false);
	const show = () => (open = true);
</script>

<TextField {id} {name} {label} {help} {error} {value} readonly required onopen={show}>
	{#snippet action()}
		<HeaderIconButton
			label={m.files_dest_pick()}
			icon={FolderSearchIcon}
			onclick={show}
			testid="{id}-pick"
		/>
	{/snippet}
</TextField>
<PathPickerDialog bind:open title={m.files_dest_title()} dirsOnly writable {onpick} />
