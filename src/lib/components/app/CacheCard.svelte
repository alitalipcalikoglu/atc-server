<script lang="ts">
	// The cache of a site: how long browsers keep its files, and clearing what Cloudflare keeps.
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import SwitchRow from '#lib/components/app/SwitchRow.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { href } from '#lib/href.js';
	import { toast } from '#lib/toast.js';
	import * as m from '#lib/paraglide/messages.js';

	let {
		cache,
		purge,
		domains,
		dnsReady
	}: {
		/** The saved rules, one per line. */
		cache: string;
		purge: boolean;
		domains: readonly string[];
		/** A Cloudflare token is stored: without one there is nothing to clear. */
		dnsReady: boolean;
	} = $props();

	const count = $derived(cache.split('\n').filter(Boolean).length);
	let open = $state(false);
	let text = $state('');
	const edit = (): void => {
		text = cache;
		open = true;
	};
</script>

<SectionCard
	title={m.sitecache_title()}
	description={m.sitecache_desc()}
	layout="rows"
	data-testid="site-cache"
>
	<SettingRow
		label={m.sitecache_rules_label()}
		description={count ? m.sitecache_rules_count({ count }) : m.sitecache_rules_none()}
	>
		{#snippet control()}
			<Button variant="secondary" class="tap" onclick={edit}>{m.action_edit()}</Button>
		{/snippet}
	</SettingRow>
	{#if dnsReady}
		<SwitchRow
			label={m.sitecache_auto_label()}
			description={m.sitecache_auto_desc()}
			checked={purge}
			live={{
				action: 'rulesPurge',
				fields: (on) => ({ on: on ? '1' : '0' }),
				done: (on) => (on ? m.sitecache_auto_on() : m.sitecache_auto_off())
			}}
		/>
		<SettingRow label={m.sitecache_purge_label()} description={m.sitecache_purge_desc()}>
			{#snippet control()}
				<ConfirmForm
					action={act('cachePurge')}
					label={m.sitecache_purge()}
					title={m.sitecache_purge_title()}
					description={m.sitecache_purge_confirm({ domains: domains.join(', ') })}
					confirmLabel={m.sitecache_purge_submit()}
					done={() => m.sitecache_purged()}
					failed={(error: string) => toast.error(error)}
				/>
			{/snippet}
		</SettingRow>
	{:else}
		<SettingRow label={m.sitecache_purge_label()} description={m.sitecache_purge_no_provider()}>
			{#snippet control()}
				<Button variant="secondary" class="tap" href={href('/settings?tab=dns')}>
					{m.sitecache_connect()}
				</Button>
			{/snippet}
		</SettingRow>
	{/if}
</SectionCard>

<FormDialog
	bind:open
	title={m.sitecache_rules_label()}
	description={m.sitecache_rules_dialog_desc()}
	action={act('rulesCache')}
	submitLabel={m.action_save()}
	onsuccess={() => {
		open = false;
		toast.success(m.sitecache_rules_saved());
	}}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-cache"
			name="cache"
			label={m.sitecache_rules_field()}
			help={m.sitecache_rules_help()}
			error={errors.cache}
			rows={6}
			mono
			bind:value={text}
		/>
	{/snippet}
</FormDialog>
