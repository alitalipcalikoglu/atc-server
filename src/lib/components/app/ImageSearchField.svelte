<script lang="ts">
	// Image name field with a Docker Hub search beside it: Enter or "İmaj bul" lists the hits under
	// the field, a picked hit fills the field. Used by the pull dialog and the database create dialog.
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import ImageSearchList from '#lib/components/app/ImageSearchList.svelte';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		name,
		label,
		help,
		error,
		value = $bindable(''),
		required,
		fallback = ''
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		value?: string;
		required?: boolean;
		/** Searched when the field is empty (the engine's default image, for instance). */
		fallback?: string;
	} = $props();

	let term = $state('');
	const find = () => (term = value.trim() || fallback);
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<div class="flex min-w-0 gap-2">
		<Input
			{id}
			bind:value
			aria-invalid={error ? true : undefined}
			aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
			{name}
			{required}
			onkeydown={(e: KeyboardEvent) => {
				if (e.key !== 'Enter') return;
				e.preventDefault();
				find();
			}}
			class="tap min-w-0 flex-1"
		/>
		<Button type="button" variant="secondary" class="tap shrink-0" onclick={find}>
			{m.docker_image_find()}
		</Button>
	</div>
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<p id="{id}-help" class="text-sm text-muted-foreground">{help}</p>
	{/if}
	<ImageSearchList {term} selected={value} onpick={(n: string) => (value = n)} />
</div>
