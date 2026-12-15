<script lang="ts">
	import { resolve } from '$app/paths';
	import type { ResolvablePath } from '#lib/paths.js';
	import FileManager from '#lib/components/files/FileManager.svelte';
	import PageHeader from '#lib/components/app/PageHeader.svelte';
	import PageTitle from '#lib/components/app/PageTitle.svelte';
	import { filesHref, parentPath } from '#lib/files.js';
	import * as m from '#lib/paraglide/messages.js';
	import { localizeHref } from '#lib/paraglide/runtime.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const q = $derived(data.query);
	const href = (path: string) => resolve(localizeHref(path) as ResolvablePath);
</script>

<PageTitle section={`${q.path} · ${m.nav_files()}`} />

<PageHeader
	title={m.nav_files()}
	back={q.path === '/' ? undefined : href(filesHref(parentPath(q.path), q))}
>
	{#snippet meta()}{m.files_desc()}{/snippet}
</PageHeader>

<FileManager {data} scope="files" />
