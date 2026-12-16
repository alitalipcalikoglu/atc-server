<script lang="ts">
	import FileManager from '#lib/components/files/FileManager.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { filesHref, parentPath } from '#lib/files.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { PageProps } from './$types';
	import { href } from '#lib/href.js';

	let { data }: PageProps = $props();

	const q = $derived(data.query);
</script>

<PageTitle section={`${q.path} · ${m.nav_files()}`} />

<PageHeader
	title={m.nav_files()}
	back={q.path === '/' ? undefined : href(filesHref(parentPath(q.path), q))}
>
	{#snippet meta()}{m.files_desc()}{/snippet}
</PageHeader>

<FileManager {data} scope="files" />
