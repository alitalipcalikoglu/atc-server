<script lang="ts">
	// The image field of every Docker form: read-only, so a name is never half typed. A click, Enter or
	// the search button opens the picker (Docker Hub search + version, or a full reference).
	import SearchIcon from '@lucide/svelte/icons/search';
	import HeaderIconButton from '#lib/components/app/HeaderIconButton.svelte';
	import ImagePickerDialog from '#lib/components/app/ImagePickerDialog.svelte';
	import TextField from '#lib/components/app/TextField.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		help,
		error,
		value,
		onpick
	}: {
		id: string;
		help: string;
		error?: string;
		value: string;
		onpick: (image: string) => void;
	} = $props();

	let open = $state(false);
	const show = () => (open = true);
</script>

<TextField
	{id}
	name="image"
	label={m.docker_field_image()}
	{help}
	{error}
	{value}
	readonly
	required
	onopen={show}
>
	{#snippet action()}
		<HeaderIconButton
			label={m.docker_image_pick()}
			icon={SearchIcon}
			onclick={show}
			testid="docker-image-pick"
		/>
	{/snippet}
</TextField>
<ImagePickerDialog bind:open {onpick} />
