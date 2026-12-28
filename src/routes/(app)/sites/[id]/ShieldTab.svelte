<script lang="ts">
	// What stands between the visitors and the site: how much one of them may ask, and the web
	// application firewall. Both need the panel's own build of Caddy, installed from here.
	import { act } from '#lib/action-url.js';
	import ConfirmForm from '#lib/components/app/ConfirmForm.svelte';
	import FormDialog from '#lib/components/app/FormDialog.svelte';
	import FormError from '#lib/components/app/FormError.svelte';
	import JobDialog from '#lib/components/app/JobDialog.svelte';
	import Notice from '#lib/components/app/Notice.svelte';
	import SectionCard from '#lib/components/app/SectionCard.svelte';
	import SelectField from '#lib/components/app/SelectField.svelte';
	import SettingRow from '#lib/components/app/SettingRow.svelte';
	import StatusBadge from '#lib/components/app/StatusBadge.svelte';
	import TextareaField from '#lib/components/app/TextareaField.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { href } from '#lib/href.js';
	import * as m from '#lib/paraglide/messages.js';
	import type { FilterView, SiteRulesView, WafMode } from '#lib/site-rules.js';
	import { toast } from '#lib/toast.js';

	let {
		siteId,
		rules,
		filter
	}: {
		siteId: string;
		rules: Pick<SiteRulesView, 'limits' | 'waf' | 'log'>;
		filter: FilterView;
	} = $props();

	const installed = $derived(filter.active !== null);
	const count = $derived(rules.limits.split('\n').filter(Boolean).length);
	const skipped = $derived(rules.waf.skip.split('\n').filter(Boolean).length);
	const unseen = $derived(rules.waf.open.split('\n').filter(Boolean).length);
	const left = $derived(
		[
			skipped ? m.siteshield_waf_skipped({ count: skipped }) : '',
			unseen ? m.siteshield_waf_open_count({ count: unseen }) : ''
		].filter(Boolean)
	);
	const guarded = $derived(rules.waf.mode !== 'off');
	/** Without the component the site is closed; a firewall that only watches keeps nothing out. */
	const shut = $derived(count > 0 || rules.waf.mode === 'block');
	/** About the component, which all sites share: the page's own window names this site. */
	let jobId = $state<string | null>(null);
	let installing = $state(false);
	let limiting = $state(false);
	let limits = $state('');
	let choosing = $state(false);
	let mode = $state<string>('off');
	let skip = $state('');
	let open = $state('');

	const modes: Record<WafMode, { label: string; tone: 'muted' | 'info' | 'ok' }> = {
		off: { label: m.siteshield_waf_off(), tone: 'muted' },
		watch: { label: m.siteshield_waf_watch(), tone: 'info' },
		block: { label: m.siteshield_waf_block(), tone: 'ok' }
	};
	const options = Object.entries(modes).map(([value, { label }]) => ({ value, label }));
	const saved = (text: string): void => {
		toast.success(text);
	};
</script>

{#if filter.reachable && !installed && (count || guarded)}
	<Notice tone={shut ? 'err' : 'warn'} title={m.siteshield_missing_title()}>
		<p>{shut ? m.siteshield_missing_closed() : m.siteshield_missing_desc()}</p>
	</Notice>
{/if}

<SectionCard
	title={m.siteshield_title()}
	description={m.siteshield_desc()}
	layout="rows"
	data-testid="site-shield"
>
	{#if !filter.reachable}
		<FormError message={m.siteshield_unreachable()} />
	{/if}
	<SettingRow
		label={m.siteshield_component()}
		description={installed
			? m.siteshield_component_on({ version: filter.active ?? '' })
			: m.siteshield_component_off()}
	>
		{#snippet badge()}
			{#if filter.reachable}
				<StatusBadge
					tone={installed ? 'ok' : 'muted'}
					text={installed ? m.siteshield_installed() : m.siteshield_absent()}
				/>
			{/if}
		{/snippet}
		{#snippet control()}
			{#if installed && filter.active !== filter.newest}
				<Button variant="secondary" class="tap" onclick={() => (installing = true)}>
					{m.siteshield_renew()}
				</Button>
			{:else if installed}
				<ConfirmForm
					action={act('filterRemove')}
					label={m.siteshield_remove()}
					title={m.siteshield_remove_title()}
					description={m.siteshield_remove_desc()}
					confirmLabel={m.siteshield_remove_submit()}
					done={(data: Record<string, unknown> | undefined) => {
						if (typeof data?.jobId === 'string') jobId = data.jobId;
					}}
					failed={(error: string) => toast.error(error)}
				/>
			{:else}
				<Button
					variant="secondary"
					class="tap"
					disabled={!filter.reachable}
					onclick={() => (installing = true)}
				>
					{m.siteshield_install()}
				</Button>
			{/if}
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.siteshield_limits()}
		description={count ? m.siteshield_limits_count({ count }) : m.siteshield_limits_none()}
	>
		{#snippet control()}
			<Button
				variant="secondary"
				class="tap"
				disabled={!installed && !count}
				aria-label={m.siteshield_limits_edit()}
				onclick={() => {
					limits = rules.limits;
					limiting = true;
				}}
			>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
	<SettingRow
		label={m.siteshield_waf()}
		description={guarded && left.length ? left.join(' · ') : m.siteshield_waf_desc()}
	>
		{#snippet badge()}
			<StatusBadge tone={modes[rules.waf.mode].tone} text={modes[rules.waf.mode].label} />
		{/snippet}
		{#snippet control()}
			{#if guarded && rules.log}
				<Button variant="ghost" class="tap" href={href(`/sites/${siteId}?tab=log&status=found`)}>
					{m.siteshield_waf_findings()}
				</Button>
			{/if}
			<Button
				variant="secondary"
				class="tap"
				disabled={!installed && !guarded}
				aria-label={m.siteshield_waf_edit()}
				onclick={() => {
					mode = rules.waf.mode;
					skip = rules.waf.skip;
					open = rules.waf.open;
					choosing = true;
				}}
			>
				{m.action_edit()}
			</Button>
		{/snippet}
	</SettingRow>
</SectionCard>

<FormDialog
	bind:open={installing}
	title={m.siteshield_install_title()}
	description={m.siteshield_install_desc()}
	action={act('filterInstall')}
	submitLabel={m.siteshield_install_submit()}
	onjob={(id: string) => (jobId = id)}
/>

<FormDialog
	bind:open={limiting}
	title={m.siteshield_limits()}
	description={m.siteshield_limits_dialog()}
	action={act('rulesLimits')}
	submitLabel={m.action_save()}
	onsuccess={() => saved(m.siteshield_limits_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<TextareaField
			id="rules-limits"
			name="limits"
			label={m.siteshield_limits_field()}
			help={m.siteshield_limits_help()}
			error={errors.limits}
			rows={5}
			mono
			bind:value={limits}
		/>
	{/snippet}
</FormDialog>

<FormDialog
	bind:open={choosing}
	title={m.siteshield_waf()}
	description={m.siteshield_waf_dialog()}
	action={act('rulesWaf')}
	submitLabel={m.action_save()}
	onsuccess={() => saved(m.siteshield_waf_saved())}
>
	{#snippet children(errors: Record<string, string>)}
		<SelectField
			id="waf-mode"
			name="mode"
			label={m.siteshield_waf_mode()}
			help={m.siteshield_waf_mode_help()}
			{options}
			error={errors.mode}
			bind:value={mode}
		/>
		<TextareaField
			id="waf-skip"
			name="skip"
			label={m.siteshield_waf_skip()}
			help={m.siteshield_waf_skip_help()}
			error={errors.skip}
			rows={3}
			mono
			bind:value={skip}
		/>
		<TextareaField
			id="waf-open"
			name="open"
			label={m.siteshield_waf_open()}
			help={m.siteshield_waf_open_help()}
			error={errors.open}
			rows={3}
			mono
			bind:value={open}
		/>
	{/snippet}
</FormDialog>

<JobDialog bind:jobId title={m.siteshield_component()} />
