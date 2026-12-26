<script lang="ts">
	// The version of an engine's official image, as a list read from Docker Hub when the field
	// appears or the engine changes.
	import type { Replies } from '#lib/api-replies.js';
	import { getJson } from '#lib/get-json.js';
	import { untrack } from 'svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import { engineDefaultVersion, engineRepo, type Engine } from '#lib/databases.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		id,
		engine,
		initial,
		help,
		error
	}: {
		id: string;
		engine: Engine;
		/** Chosen at first; the engine's default version without it. */
		initial?: string;
		/** Instead of where the list comes from. */
		help?: string;
		error?: string;
	} = $props();

	let versions = $state<string[]>([]);
	let version = $state('');
	let loaded = $state<'loading' | 'ok' | 'failed'>('loading');
	$effect(() => {
		const of = engine;
		const first = initial ?? engineDefaultVersion(of);
		let stale = false;
		untrack(() => {
			loaded = 'loading';
			versions = [first];
			version = first;
		});
		void getJson<Replies['databases/versions']>(`/api/databases/versions?engine=${of}`, {
			quiet: true
		})
			.then((data) => {
				if (stale) return;
				const list = data.versions.length > 0 ? data.versions : [data.default];
				const want = initial ?? data.default;
				// the version it runs may have left the list
				versions = initial && !list.includes(initial) ? [initial, ...list] : list;
				version = versions.includes(want) ? want : versions[0];
				loaded = 'ok';
			})
			.catch(() => {
				if (!stale) loaded = 'failed';
			});
		return () => {
			stale = true;
		};
	});
	const text = $derived(
		loaded === 'loading'
			? m.db_versions_loading()
			: loaded === 'failed'
				? m.db_versions_failed({ version: initial ?? engineDefaultVersion(engine) })
				: (help ?? m.db_field_version_help({ repo: engineRepo(engine) }))
	);
</script>

<SelectField
	{id}
	name="version"
	label={m.db_field_version()}
	options={versions.map((v) => ({ value: v, label: v }))}
	bind:value={version}
	help={text}
	{error}
/>
