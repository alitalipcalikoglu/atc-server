<script lang="ts">
	// The Docker Hub picker as a dialog: a read-only image field opens it, "Seç" hands the chosen
	// reference back. Nothing is submitted here; the caller's form carries the value.
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ImagePicker from '#lib/components/app/ImagePicker.svelte';
	import { IMAGE_REF } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		open = $bindable(false),
		onpick
	}: {
		open?: boolean;
		onpick: (image: string) => void;
	} = $props();

	let image = $state('');
	const valid = $derived(IMAGE_REF.test(image));

	function choose(): void {
		if (!valid) return;
		onpick(image);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.docker_image_pick_title()}</Dialog.Title>
			<Dialog.Description>{m.docker_image_pick_desc()}</Dialog.Description>
		</Dialog.Header>
		<ImagePicker
			id="docker-image-picker"
			name="pickedImage"
			label={m.docker_field_image()}
			help={m.docker_field_image_help()}
			bind:value={image}
		/>
		<Dialog.Footer>
			<Dialog.Close>
				{#snippet child({ props })}
					<Button {...props} variant="secondary" class="tap">{m.action_cancel()}</Button>
				{/snippet}
			</Dialog.Close>
			<Button type="button" class="tap" disabled={!valid} onclick={choose}>
				{m.docker_image_pick_submit()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
