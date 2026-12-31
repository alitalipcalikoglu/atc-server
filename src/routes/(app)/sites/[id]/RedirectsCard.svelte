<script lang="ts">
	// Where a site sends its visitors on: https, www, single addresses, paths, and what the answers say.
	import { whenOpened } from '#lib/when-opened.svelte.js';
	import { toast } from '#lib/toast.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import Muted from '#lib/components/app/Muted.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { act } from '#lib/action-url.js';
	import { canonicalLabels } from '#lib/sites-labels.js';
	import type { Canonical, SiteRulesView } from '#lib/site-rules.js';
	import RedirectFields from '#lib/components/app/RedirectFields.svelte';
	import type { SiteView } from '#lib/sites.js';
	import * as m from '#lib/paraglide/messages.js';
	import RuleTextDialog from './RuleTextDialog.svelte';

	let {
		site,
		rules,
		apps
	}: {
		site: SiteView;
		rules: SiteRulesView;
		/** Ids of the apps a path can lead to. */
		apps: readonly string[];
	} = $props();

	let dialog = $state<'redirects' | 'paths' | 'headers' | null>(null);
	const appTargets = $derived(apps.map((a) => `app:${a}`).join(', '));
	const count = (text: string): number => text.split('\n').filter((l) => l.trim()).length;
	const example = $derived(
		site.domains.find((d) => !d.startsWith('www.') && !d.startsWith('*.')) ?? 'example.com'
	);

	let form = $state<{ canonical: Canonical; https: boolean; redirects: string }>({
		canonical: 'none',
		https: true,
		redirects: ''
	});
	whenOpened(
		() => dialog === 'redirects',
		() => (form = { canonical: rules.canonical, https: rules.https, redirects: rules.redirects })
	);
</script>

<SectionCard title={m.siterules_redirects_title()} description={m.siterules_redirects_desc()}>
	<SettingRow
		label={m.siterules_redirects_label()}
		description={[
			...(site.tls === 'auto' && rules.https ? [m.redirect_https_on()] : []),
			canonicalLabels[rules.canonical](),
			m.siterules_redirects_count({ count: count(rules.redirects) })
		].join(' · ')}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={() => (dialog = 'redirects')}>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.siterules_paths_label()}
		description={m.siterules_paths_count({ count: count(rules.paths) })}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={() => (dialog = 'paths')}>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.siterules_headers_label()}
		description={m.siterules_headers_count({ count: count(rules.headers) })}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={() => (dialog = 'headers')}>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<FormDialog
	bind:open={() => dialog === 'redirects', (v) => (dialog = v ? 'redirects' : null)}
	title={m.siterules_redirects_label()}
	description={m.siterules_redirects_dialog_desc()}
	action={act('rulesRedirects')}
	submitLabel={m.action_save()}
	onsuccess={() => {
		dialog = null;
		toast.success(m.siterules_redirects_saved());
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<RedirectFields
			idPrefix="rules"
			domain={example}
			showHttps={site.tls === 'auto'}
			note={m.siterules_canonical_both_names()}
			error={errors.canonical}
			bind:canonical={form.canonical}
			bind:https={form.https}
		/>
		<TextareaField
			id="rules-redirects"
			name="redirects"
			label={m.siterules_redirects_field()}
			help={m.siterules_redirects_help()}
			error={errors.redirects}
			rows={6}
			mono
			bind:value={form.redirects}
		/>
	{/snippet}
</FormDialog>

<RuleTextDialog
	bind:open={() => dialog === 'paths', (v) => (dialog = v ? 'paths' : null)}
	title={m.siterules_paths_label()}
	description={m.siterules_paths_dialog_desc()}
	action="rulesPaths"
	name="paths"
	label={m.siterules_paths_field()}
	help={m.siterules_paths_help()}
	saved={rules.paths}
	done={m.siterules_paths_saved()}
>
	{#snippet note()}
		{#if apps.length}
			<Muted>{m.siterules_paths_apps({ list: appTargets })}</Muted>
		{/if}
	{/snippet}
</RuleTextDialog>

<RuleTextDialog
	bind:open={() => dialog === 'headers', (v) => (dialog = v ? 'headers' : null)}
	title={m.siterules_headers_label()}
	description={m.siterules_headers_dialog_desc()}
	action="rulesHeaders"
	name="headers"
	label={m.siterules_headers_field()}
	help={m.siterules_headers_help()}
	saved={rules.headers}
	done={m.siterules_headers_saved()}
/>
