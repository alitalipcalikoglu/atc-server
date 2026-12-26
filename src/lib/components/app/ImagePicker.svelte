<script lang="ts">
	// Image name with a Docker Hub search beside it: Enter or "İmaj bul" lists the hits under the
	// field, a picked hit fills the field and loads its tags into a version picker. `value` is the
	// reference to use (name:tag when a version is picked, the typed text otherwise).
	import type { HubTag } from '#lib/docker.js';
	import { untrack } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import ComboboxField from '#lib/components/app/ComboboxField.svelte';
	import ImageSearchList from '#lib/components/app/ImageSearchList.svelte';
	import { fetchImageTags } from '#lib/docker-requests.js';
	import { imageRef } from '#lib/docker.js';
	import * as m from '#lib/paraglide/messages.js';
	import Muted from '#lib/components/app/Muted.svelte';

	let {
		id,
		name,
		label,
		help,
		error,
		value = $bindable(''),
		required
	}: {
		id: string;
		name: string;
		label: string;
		help?: string;
		error?: string;
		/** The image reference the form submits. */
		value?: string;
		required?: boolean;
	} = $props();

	let text = $state(untrack(() => value));
	let term = $state('');
	let picked = $state('');
	let tags = $state<HubTag[]>([]);
	let tag = $state('');
	let tagsLoading = $state(false);
	let tagsFailed = $state(false);

	const find = () => (term = text.trim());
	// the version applies while the field still names the picked repository
	const tagged = $derived(picked !== '' && text.trim() === picked);
	const tagOptions = $derived(tags.map((t) => ({ value: t.name, label: t.name })));

	$effect(() => {
		value = tagged ? imageRef(picked, tag) : text.trim();
	});

	async function pick(hit: string): Promise<void> {
		text = hit;
		picked = hit;
		tags = [];
		tag = '';
		tagsFailed = false;
		tagsLoading = true;
		const list = await fetchImageTags(hit);
		if (picked !== hit) return;
		tagsLoading = false;
		if (list === null) {
			tagsFailed = true;
			return;
		}
		tags = list;
		tag = list.some((t) => t.name === 'latest') ? 'latest' : (list[0]?.name ?? '');
	}
</script>

<div class="flex min-w-0 flex-col gap-1.5">
	<Label for={id}>{label}</Label>
	<div class="flex min-w-0 gap-2">
		<Input
			{id}
			bind:value={text}
			aria-invalid={error ? true : undefined}
			aria-describedby={error ? `${id}-error` : help ? `${id}-help` : undefined}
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
	<input type="hidden" {name} {value} />
	{#if error}
		<p id="{id}-error" class="text-sm text-destructive">{error}</p>
	{:else if help}
		<Muted id="{id}-help">{help}</Muted>
	{/if}
	<ImageSearchList {term} selected={text} onpick={(n: string) => void pick(n)} />
	{#if tagged}
		<div class="flex min-w-0 flex-col gap-1.5" data-testid="image-tags">
			{#if tagsFailed}
				<Muted>{m.docker_tags_failed()}</Muted>
			{:else}
				<ComboboxField
					id="{id}-tag"
					name="{name}Tag"
					label={m.docker_field_tag()}
					options={tagOptions}
					bind:value={tag}
					placeholder={m.docker_field_tag_placeholder()}
					emptyText={m.docker_field_tag_empty()}
					loadingText={m.docker_tags_loading()}
					loading={tagsLoading}
					help={tagsLoading ? undefined : m.docker_tags_hint({ count: tags.length })}
				/>
			{/if}
		</div>
	{/if}
</div>
